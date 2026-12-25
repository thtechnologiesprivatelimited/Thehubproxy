package httpapi

import "encoding/json"

func permsUnmarshal(raw []byte, v any) error { return json.Unmarshal(raw, v) }
