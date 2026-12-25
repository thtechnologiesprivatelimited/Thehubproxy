package imaging

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"strings"
	"testing"
)

// solid builds a w x h image whose left half is red and right half is blue, so
// orientation changes are detectable from the pixels rather than only from the
// dimensions.
func solid(w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if x < w/2 {
				img.Set(x, y, color.RGBA{R: 220, A: 255})
			} else {
				img.Set(x, y, color.RGBA{B: 220, A: 255})
			}
		}
	}
	return img
}

func encodeJPEG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatalf("encode: %v", err)
	}
	return buf.Bytes()
}

func encodePNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode: %v", err)
	}
	return buf.Bytes()
}

func decodeSize(t *testing.T, raw []byte) (int, int) {
	t.Helper()
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("decode result: %v", err)
	}
	if format != "jpeg" {
		t.Fatalf("expected a jpeg thumbnail, got %q", format)
	}
	return cfg.Width, cfg.Height
}

func TestThumbnailScalesDownPreservingAspect(t *testing.T) {
	out, err := Thumbnail(bytes.NewReader(encodeJPEG(t, solid(1600, 800))), 512, 82)
	if err != nil {
		t.Fatalf("Thumbnail: %v", err)
	}
	if w, h := decodeSize(t, out); w != 512 || h != 256 {
		t.Fatalf("got %dx%d, want 512x256", w, h)
	}
}

func TestThumbnailUsesLongestEdge(t *testing.T) {
	// Portrait: the height is what should be clamped to maxDim.
	out, err := Thumbnail(bytes.NewReader(encodeJPEG(t, solid(400, 1200))), 300, 82)
	if err != nil {
		t.Fatalf("Thumbnail: %v", err)
	}
	if w, h := decodeSize(t, out); w != 100 || h != 300 {
		t.Fatalf("got %dx%d, want 100x300", w, h)
	}
}

func TestThumbnailNeverUpscales(t *testing.T) {
	// A 64px icon must not become a blurry 512px one.
	out, err := Thumbnail(bytes.NewReader(encodePNG(t, solid(64, 32))), 512, 82)
	if err != nil {
		t.Fatalf("Thumbnail: %v", err)
	}
	if w, h := decodeSize(t, out); w != 64 || h != 32 {
		t.Fatalf("got %dx%d, want the original 64x32", w, h)
	}
}

func TestThumbnailAcceptsPNG(t *testing.T) {
	if _, err := Thumbnail(bytes.NewReader(encodePNG(t, solid(800, 600))), 256, 82); err != nil {
		t.Fatalf("PNG should be supported: %v", err)
	}
}

func TestThumbnailRejectsNonImages(t *testing.T) {
	_, err := Thumbnail(strings.NewReader("this is definitely not an image"), 512, 82)
	if err == nil {
		t.Fatal("expected an error for non-image input")
	}
}

func TestThumbnailRejectsOversizedSource(t *testing.T) {
	// A reader that never ends: the size guard must stop it rather than trying
	// to buffer forever.
	endless := &repeatReader{b: 'x'}
	_, err := Thumbnail(endless, 512, 82)
	if err != ErrTooLarge {
		t.Fatalf("got %v, want ErrTooLarge", err)
	}
}

type repeatReader struct{ b byte }

func (r *repeatReader) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = r.b
	}
	return len(p), nil
}

// withExifOrientation splices a minimal APP1/Exif segment carrying tag 0x0112
// straight after the JPEG's SOI marker.
func withExifOrientation(t *testing.T, jpg []byte, orientation byte) []byte {
	t.Helper()
	if len(jpg) < 2 || jpg[0] != 0xFF || jpg[1] != 0xD8 {
		t.Fatal("input is not a JPEG")
	}

	payload := []byte{'E', 'x', 'i', 'f', 0, 0}
	tiff := []byte{
		'I', 'I', 0x2A, 0x00, // little-endian TIFF header
		0x08, 0x00, 0x00, 0x00, // offset of the first IFD
		0x01, 0x00, // one entry
		0x12, 0x01, // tag 0x0112 (Orientation)
		0x03, 0x00, // type SHORT
		0x01, 0x00, 0x00, 0x00, // count 1
		orientation, 0x00, 0x00, 0x00, // value, left-aligned
		0x00, 0x00, 0x00, 0x00, // no next IFD
	}
	payload = append(payload, tiff...)

	segLen := len(payload) + 2
	seg := []byte{0xFF, 0xE1, byte(segLen >> 8), byte(segLen)}
	seg = append(seg, payload...)

	out := append([]byte{0xFF, 0xD8}, seg...)
	return append(out, jpg[2:]...)
}

func TestExifOrientationIsRead(t *testing.T) {
	base := encodeJPEG(t, solid(100, 50))
	for _, want := range []int{1, 3, 6, 8} {
		got := exifOrientation(withExifOrientation(t, base, byte(want)))
		if got != want {
			t.Fatalf("orientation %d: got %d", want, got)
		}
	}
}

func TestExifOrientationDefaultsToNormal(t *testing.T) {
	if got := exifOrientation(encodeJPEG(t, solid(10, 10))); got != 1 {
		t.Fatalf("a JPEG with no EXIF should read as 1, got %d", got)
	}
	if got := exifOrientation(encodePNG(t, solid(10, 10))); got != 1 {
		t.Fatalf("a PNG should read as 1, got %d", got)
	}
	if got := exifOrientation([]byte{0xFF}); got != 1 {
		t.Fatalf("truncated input should read as 1, got %d", got)
	}
}

func TestThumbnailAppliesRotation(t *testing.T) {
	// Orientation 6 means "rotate 90 degrees clockwise to display", so a
	// landscape source must come out portrait. Without this, every photo taken
	// on a phone held upright renders on its side.
	landscape := encodeJPEG(t, solid(400, 200))
	rotated, err := Thumbnail(bytes.NewReader(withExifOrientation(t, landscape, 6)), 512, 82)
	if err != nil {
		t.Fatalf("Thumbnail: %v", err)
	}
	if w, h := decodeSize(t, rotated); w != 200 || h != 400 {
		t.Fatalf("orientation 6 should swap the axes: got %dx%d, want 200x400", w, h)
	}

	// And orientation 1 must leave them alone.
	upright, err := Thumbnail(bytes.NewReader(withExifOrientation(t, landscape, 1)), 512, 82)
	if err != nil {
		t.Fatalf("Thumbnail: %v", err)
	}
	if w, h := decodeSize(t, upright); w != 400 || h != 200 {
		t.Fatalf("orientation 1 should not rotate: got %dx%d, want 400x200", w, h)
	}
}

func TestThumbnailOrientationMovesPixels(t *testing.T) {
	// Dimensions alone would also match a plain transpose, so check the content
	// actually lands where a 90-degree clockwise turn puts it: the red left half
	// becomes the top half.
	src := encodeJPEG(t, solid(400, 200))
	out, err := Thumbnail(bytes.NewReader(withExifOrientation(t, src, 6)), 512, 95)
	if err != nil {
		t.Fatalf("Thumbnail: %v", err)
	}
	img, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	b := img.Bounds()
	topR, _, topB, _ := img.At(b.Dx()/2, b.Dy()/4).RGBA()
	botR, _, botB, _ := img.At(b.Dx()/2, b.Dy()*3/4).RGBA()
	if topR <= topB {
		t.Fatalf("top half should be red-dominant, got r=%d b=%d", topR, topB)
	}
	if botB <= botR {
		t.Fatalf("bottom half should be blue-dominant, got r=%d b=%d", botR, botB)
	}
}
