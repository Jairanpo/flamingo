package server

import (
	"net/url"
	"testing"
)

func TestLinkFamily(t *testing.T) {
	for link, want := range map[string]string{
		"https://r1.googlevideo.com/videoplayback?expire=1&ip=2806%3A2f0%3A1::5&itag=18":            "tcp6",
		"https://r1.googlevideo.com/videoplayback?ip=189.203.10.4&itag=18":                          "tcp4",
		"https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1/ip/2806:2f0:1::5/id/x": "tcp6",
		"https://www.youtube.com/api/timedtext?v=x&lang=en":                                         "",
	} {
		u, _ := url.Parse(link)
		if got := linkFamily(u); got != want {
			t.Errorf("%s: %q, want %q", link, got, want)
		}
	}
}
