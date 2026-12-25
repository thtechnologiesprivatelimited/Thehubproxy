package auth

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// OTPService issues and verifies 6-digit phone OTPs, rate-limited per phone in
// Valkey. MockOTP logs the code instead of sending (dev). TestPhoneCodes maps
// specific phones to fixed codes (prod-safe, scoped per number).
type OTPService struct {
	rdb        *redis.Client
	authKey    string
	templateID string
	mock       bool
	demoCode   string
	testCodes  map[string]string
	log        *slog.Logger
	http       *http.Client
}

func NewOTPService(rdb *redis.Client, authKey, templateID string, mock bool, demoCode string, testCodes map[string]string, log *slog.Logger) *OTPService {
	return &OTPService{
		rdb: rdb, authKey: authKey, templateID: templateID, mock: mock,
		demoCode: demoCode, testCodes: testCodes, log: log,
		http: &http.Client{Timeout: 10 * time.Second},
	}
}

func ParseTestPhoneCodes(s string) map[string]string {
	m := map[string]string{}
	for _, pair := range strings.Split(s, ",") {
		kv := strings.SplitN(strings.TrimSpace(pair), ":", 2)
		if len(kv) == 2 && kv[0] != "" {
			m[kv[0]] = kv[1]
		}
	}
	return m
}

const otpTTL = 5 * time.Minute

func (s *OTPService) key(phone string) string { return "otp:" + phone }

// Request generates + stores a code and sends it (unless mock/test). Returns a
// rate-limit error if requested too often.
func (s *OTPService) Request(ctx context.Context, phone string) error {
	if code, ok := s.testCodes[phone]; ok {
		return s.rdb.Set(ctx, s.key(phone), code, otpTTL).Err()
	}
	// Per-phone cooldown: 1 request / 30s.
	cool := "otp:cool:" + phone
	if set, _ := s.rdb.SetNX(ctx, cool, "1", 30*time.Second).Result(); !set {
		return fmt.Errorf("otp requested too recently")
	}

	code := s.demoCode
	if code == "" {
		code = randomCode()
	}
	if err := s.rdb.Set(ctx, s.key(phone), code, otpTTL).Err(); err != nil {
		return err
	}
	if s.mock || s.demoCode != "" {
		s.log.Info("mock OTP", "phone", phone, "code", code)
		return nil
	}
	return s.send(ctx, phone, code)
}

// Verify checks the code and consumes it on success.
func (s *OTPService) Verify(ctx context.Context, phone, code string) (bool, error) {
	want, err := s.rdb.Get(ctx, s.key(phone)).Result()
	if err == redis.Nil {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if want != code {
		return false, nil
	}
	_ = s.rdb.Del(ctx, s.key(phone)).Err()
	return true, nil
}

func randomCode() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(900000))
	return fmt.Sprintf("%06d", n.Int64()+100000)
}

func (s *OTPService) send(ctx context.Context, phone, code string) error {
	endpoint := "https://control.msg91.com/api/v5/otp"
	q := url.Values{}
	q.Set("authkey", s.authKey)
	q.Set("mobile", phone)
	q.Set("otp", code)
	if s.templateID != "" {
		q.Set("template_id", s.templateID)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint+"?"+q.Encode(), nil)
	resp, err := s.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("msg91: status %d: %s", resp.StatusCode, body)
	}
	return nil
}
