// Package dec is the platform-wide fixed-point numeric type. Money is 2 dp,
// quantities are 3 dp in the item's base UOM (SRS Section 6 conventions).
// Raw floats must never carry money or stock quantities anywhere in the codebase.
package dec

import "github.com/shopspring/decimal"

type D = decimal.Decimal

var Zero = decimal.Zero

func New(s string) (D, error) { return decimal.NewFromString(s) }
func MustNew(s string) D      { return decimal.RequireFromString(s) }
func FromInt(i int64) D       { return decimal.NewFromInt(i) }

// Money rounds half-up to 2 decimal places (rupees and paise).
func Money(d D) D { return d.Round(2) }

// Qty rounds half-up to 3 decimal places (base-UOM quantities).
func Qty(d D) D { return d.Round(3) }
