package ingest

import (
	"fmt"
	"net/url"
	"strings"
)

// shareHosts is the allowlist of TeraBox mirror domains (all one Dubox backend).
// The endpoint rejects anything else so the bot can't be pointed at arbitrary URLs.
var shareHosts = map[string]bool{
	"terabox.com": true, "www.terabox.com": true,
	"terabox.app": true, "www.terabox.app": true, "dm.terabox.app": true,
	"1024terabox.com": true, "1024tera.com": true, "www.1024tera.com": true, "dm.1024tera.com": true,
	"teraboxapp.com": true, "www.teraboxapp.com": true,
	"teraboxlink.com": true, "teraboxshare.com": true, "www.teraboxshare.com": true,
	"terasharelink.com": true, "terasharefile.com": true, "terafileshare.com": true,
	"freeterabox.com": true, "www.freeterabox.com": true,
	"nephobox.com": true, "www.nephobox.com": true,
	"4funbox.com": true, "4funbox.co": true, "www.4funbox.com": true,
	"mirrobox.com": true, "www.mirrobox.com": true,
	"momerybox.com": true, "www.momerybox.com": true,
	"tibibox.com": true, "www.tibibox.com": true,
	"dubox.com": true,
}

// HostAllowed reports whether raw is a recognized TeraBox share host.
func HostAllowed(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	return shareHosts[strings.ToLower(u.Hostname())]
}

// ExtractSurl pulls the share token from /s/<token> or ?surl=<token> and returns
// it WITHOUT a leading "1" (the canonical surl form used as the job/dedup key).
func ExtractSurl(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", fmt.Errorf("bad_link")
	}
	tok := u.Query().Get("surl")
	if tok == "" {
		parts := strings.Split(strings.Trim(u.Path, "/"), "/")
		for i, p := range parts {
			if p == "s" && i+1 < len(parts) {
				tok = parts[i+1]
				break
			}
		}
	}
	if tok == "" {
		return "", fmt.Errorf("bad_link")
	}
	return strings.TrimPrefix(tok, "1"), nil
}
