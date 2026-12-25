// Package imaging produces small preview images from stored originals.
//
// Videos already get a poster from the ffmpeg worker. Images had nothing, so
// every client that wanted a thumbnail had to download the full original: a
// 4 MB photo to draw a 34 px row icon. This package is the other half of that
// fix, and the handler that uses it caches the result in object storage so the
// work happens once per file, ever.
package imaging

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"

	// Decoders. Blank imports register the formats with image.Decode.
	_ "image/gif"
	_ "image/png"

	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"

	xdraw "golang.org/x/image/draw"
)

// MaxSourceBytes bounds how much of an original we are willing to read. Beyond
// this a thumbnail is not worth the memory, and the client falls back to its
// type icon.
const MaxSourceBytes = 64 << 20

// MaxSourcePixels guards against a decompression bomb: a few-kilobyte file can
// declare a 50000x50000 canvas, which would allocate ~10 GB on decode. The
// dimensions are checked from the header before any pixels are read.
const MaxSourcePixels = 100_000_000

// ErrTooLarge means the source exceeded a safety bound and no thumbnail was
// produced. It is expected, not exceptional: callers should fall through to a
// placeholder rather than treat it as a failure.
var ErrTooLarge = errors.New("imaging: source image too large to thumbnail")

// Thumbnail decodes an image, corrects its EXIF orientation, scales it to fit
// within maxDim on its longest side, and encodes it as JPEG.
//
// Scaling only ever shrinks: an image already smaller than maxDim is re-encoded
// at its own size rather than blown up, so a 64 px icon does not become a blurry
// 512 px one.
func Thumbnail(r io.Reader, maxDim int, quality int) ([]byte, error) {
	// Read once into memory so the header can be inspected before committing to
	// a full decode. Bounded by MaxSourceBytes, plus one byte so an
	// exactly-at-the-limit read is still detectable as an overflow.
	raw, err := io.ReadAll(io.LimitReader(r, MaxSourceBytes+1))
	if err != nil {
		return nil, fmt.Errorf("imaging: read source: %w", err)
	}
	if len(raw) > MaxSourceBytes {
		return nil, ErrTooLarge
	}

	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("imaging: unsupported image: %w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 {
		return nil, errors.New("imaging: image has no dimensions")
	}
	if int64(cfg.Width)*int64(cfg.Height) > MaxSourcePixels {
		return nil, ErrTooLarge
	}

	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("imaging: decode: %w", err)
	}

	// Phone cameras record rotation in EXIF rather than rotating the pixels, so
	// skipping this leaves every portrait photo lying on its side.
	src = applyOrientation(src, exifOrientation(raw))

	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if longest := max(w, h); longest > maxDim {
		scale := float64(maxDim) / float64(longest)
		w = max(1, int(float64(w)*scale))
		h = max(1, int(float64(h)*scale))
	}

	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	// CatmullRom is the sharpest of the x/image kernels and the cost is
	// irrelevant here: this runs once per file, not per request.
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, b, xdraw.Src, nil)

	var out bytes.Buffer
	if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: quality}); err != nil {
		return nil, fmt.Errorf("imaging: encode: %w", err)
	}
	return out.Bytes(), nil
}

// applyOrientation maps the eight EXIF orientation values onto pixel transforms.
// 1 (and anything unrecognised) is a no-op.
func applyOrientation(src image.Image, orientation int) image.Image {
	switch orientation {
	case 2:
		return remap(src, false, func(x, y, w, _ int) (int, int) { return w - 1 - x, y })
	case 3:
		return remap(src, false, func(x, y, w, h int) (int, int) { return w - 1 - x, h - 1 - y })
	case 4:
		return remap(src, false, func(x, y, _, h int) (int, int) { return x, h - 1 - y })
	case 5:
		return remap(src, true, func(x, y, _, _ int) (int, int) { return y, x })
	case 6:
		return remap(src, true, func(x, y, _, h int) (int, int) { return h - 1 - y, x })
	case 7:
		return remap(src, true, func(x, y, w, h int) (int, int) { return h - 1 - y, w - 1 - x })
	case 8:
		return remap(src, true, func(x, y, w, _ int) (int, int) { return y, w - 1 - x })
	default:
		return src
	}
}

// remap rebuilds an image through a coordinate transform. swap reports whether
// the transform exchanges width and height (the 90 degree cases).
func remap(src image.Image, swap bool, at func(x, y, w, h int) (int, int)) image.Image {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	outW, outH := w, h
	if swap {
		outW, outH = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, outW, outH))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			nx, ny := at(x, y, w, h)
			dst.Set(nx, ny, src.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	return dst
}

// exifOrientation pulls tag 0x0112 out of a JPEG's APP1 segment. It is a
// deliberately small reader: only the orientation matters here, and pulling in
// a full EXIF library for one 16-bit value would be a poor trade. Returns 1
// (normal) for anything it cannot read, including non-JPEG input.
func exifOrientation(raw []byte) int {
	const normal = 1
	if len(raw) < 4 || raw[0] != 0xFF || raw[1] != 0xD8 { // not a JPEG (SOI)
		return normal
	}

	// Walk the marker segments looking for APP1/Exif.
	for i := 2; i+4 <= len(raw); {
		if raw[i] != 0xFF {
			return normal // out of sync with the segment structure
		}
		marker := raw[i+1]
		if marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			i += 2
			continue
		}
		if marker == 0xDA || marker == 0xD9 { // start of scan / end: no EXIF
			return normal
		}
		if i+4 > len(raw) {
			return normal
		}
		segLen := int(raw[i+2])<<8 | int(raw[i+3])
		if segLen < 2 || i+2+segLen > len(raw) {
			return normal
		}
		if marker == 0xE1 {
			seg := raw[i+4 : i+2+segLen]
			if o, ok := orientationFromExif(seg); ok {
				return o
			}
		}
		i += 2 + segLen
	}
	return normal
}

func orientationFromExif(seg []byte) (int, bool) {
	if len(seg) < 14 || string(seg[:6]) != "Exif\x00\x00" {
		return 0, false
	}
	tiff := seg[6:]

	var be bool
	switch {
	case tiff[0] == 'M' && tiff[1] == 'M':
		be = true
	case tiff[0] == 'I' && tiff[1] == 'I':
		be = false
	default:
		return 0, false
	}

	u16 := func(b []byte) int {
		if be {
			return int(b[0])<<8 | int(b[1])
		}
		return int(b[1])<<8 | int(b[0])
	}
	u32 := func(b []byte) int {
		if be {
			return int(b[0])<<24 | int(b[1])<<16 | int(b[2])<<8 | int(b[3])
		}
		return int(b[3])<<24 | int(b[2])<<16 | int(b[1])<<8 | int(b[0])
	}

	if len(tiff) < 8 {
		return 0, false
	}
	ifd := u32(tiff[4:8])
	if ifd < 8 || ifd+2 > len(tiff) {
		return 0, false
	}
	count := u16(tiff[ifd : ifd+2])
	for i := 0; i < count; i++ {
		off := ifd + 2 + i*12
		if off+12 > len(tiff) {
			return 0, false
		}
		if u16(tiff[off:off+2]) == 0x0112 {
			// SHORT value, stored left-aligned in the 4-byte value field.
			v := u16(tiff[off+8 : off+10])
			if v >= 1 && v <= 8 {
				return v, true
			}
			return 0, false
		}
	}
	return 0, false
}
