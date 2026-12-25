package push

import (
	"strings"
	"unicode/utf8"
)

// Preview turns a post body into a notification body line.
//
// It takes the FIRST non-empty line, not the first N characters. Auto-posted
// content bodies are multi-line and end in a watch URL, so a naive prefix cut
// puts "▶️ Watch the full video: https://..." in the tray, which reads like spam
// and wastes the only line the user actually sees.
//
// Truncation is rune-aware: these bodies are full of emoji and non-Latin script,
// and slicing bytes would emit a broken rune the tray renders as a replacement
// character.
func Preview(body string, max int) string {
	if max <= 0 {
		max = 120
	}
	line := ""
	for _, l := range strings.Split(body, "\n") {
		if t := strings.TrimSpace(l); t != "" {
			line = t
			break
		}
	}
	if line == "" {
		return "New post"
	}
	if utf8.RuneCountInString(line) <= max {
		return line
	}
	runes := []rune(line)
	return strings.TrimSpace(string(runes[:max])) + "…"
}
