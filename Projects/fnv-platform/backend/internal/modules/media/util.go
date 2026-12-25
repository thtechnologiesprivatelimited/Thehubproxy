package media

import (
	"io"
	"time"
)

func timeNow() time.Time { return time.Now() }

func copyStream(dst io.Writer, src io.Reader) (int64, error) { return io.Copy(dst, src) }
