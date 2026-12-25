package idem

import (
	"context"
	"encoding/json"
)

type tenancyCtx = context.Context

func jsonMarshal(v any) ([]byte, error) { return json.Marshal(v) }
