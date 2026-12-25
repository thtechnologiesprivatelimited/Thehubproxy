// Package email sends transactional emails over SMTP (e.g. Zoho). It is used for
// account email verification. When unconfigured (no host/from) it is disabled and
// Send returns an error so callers can treat delivery as best-effort.
package email

import (
	"crypto/tls"
	"fmt"
	"net"
	"net/smtp"
	"strconv"
	"strings"
	"time"
)

// Sender holds SMTP connection settings. Supports implicit TLS (port 465) and
// STARTTLS (port 587 and others).
type Sender struct {
	Host     string
	Port     int
	User     string
	Pass     string
	From     string
	FromName string
}

// Enabled reports whether SMTP is configured well enough to attempt a send.
func (s *Sender) Enabled() bool { return s != nil && s.Host != "" && s.From != "" }

// Send delivers a plaintext email. It blocks on the SMTP handshake, so callers
// should invoke it off the request path (e.g. in a goroutine).
func (s *Sender) Send(to, subject, body string) error {
	if !s.Enabled() {
		return fmt.Errorf("email: not configured")
	}
	fromHeader := s.From
	if s.FromName != "" {
		fromHeader = fmt.Sprintf("%s <%s>", s.FromName, s.From)
	}
	msg := buildMessage(fromHeader, to, subject, body)
	addr := net.JoinHostPort(s.Host, strconv.Itoa(s.Port))
	var auth smtp.Auth
	if s.User != "" {
		auth = smtp.PlainAuth("", s.User, s.Pass, s.Host)
	}
	if s.Port == 465 {
		return s.sendImplicitTLS(addr, auth, to, msg)
	}
	// STARTTLS path: smtp.SendMail upgrades to TLS when the server advertises it.
	return smtp.SendMail(addr, auth, s.From, []string{to}, msg)
}

func (s *Sender) sendImplicitTLS(addr string, auth smtp.Auth, to string, msg []byte) error {
	conn, err := tls.Dial("tcp", addr, &tls.Config{ServerName: s.Host})
	if err != nil {
		return err
	}
	c, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		return err
	}
	defer c.Close()
	if auth != nil {
		if err := c.Auth(auth); err != nil {
			return err
		}
	}
	if err := c.Mail(s.From); err != nil {
		return err
	}
	if err := c.Rcpt(to); err != nil {
		return err
	}
	w, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write(msg); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return c.Quit()
}

func buildMessage(from, to, subject, body string) []byte {
	var b strings.Builder
	b.WriteString("From: " + from + "\r\n")
	b.WriteString("To: " + to + "\r\n")
	b.WriteString("Subject: " + subject + "\r\n")
	b.WriteString("Date: " + time.Now().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	b.WriteString("\r\n")
	b.WriteString(body)
	return []byte(b.String())
}
