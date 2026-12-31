package server

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// sameFamily sends each stream request out the way its link was made.
// YouTube's links name the address that asked for them (ip=… in the
// query, or /ip/…/ in a manifest's path) and refuse any other with 403.
// yt-dlp may have asked over IPv6 (after a bot check over IPv4), while
// a plain dial is free to pick IPv4.
type sameFamily struct{ any, v4, v6 http.RoundTripper }

func newRelayTransport() *sameFamily {
	mk := func(network string) *http.Transport {
		d := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}
		t := &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			ResponseHeaderTimeout: 30 * time.Second,
			IdleConnTimeout:       90 * time.Second,
			MaxIdleConnsPerHost:   8,
			ForceAttemptHTTP2:     true,
		}
		t.DialContext = func(ctx context.Context, _, addr string) (net.Conn, error) {
			if network == "" {
				return d.DialContext(ctx, "tcp", addr)
			}
			return d.DialContext(ctx, network, addr)
		}
		return t
	}
	return &sameFamily{any: mk(""), v4: mk("tcp4"), v6: mk("tcp6")}
}

func (s *sameFamily) RoundTrip(r *http.Request) (*http.Response, error) {
	switch linkFamily(r.URL) {
	case "tcp4":
		return s.v4.RoundTrip(r)
	case "tcp6":
		return s.v6.RoundTrip(r)
	}
	return s.any.RoundTrip(r)
}

// linkFamily: "tcp4" or "tcp6" when the link names its address, else "".
func linkFamily(u *url.URL) string {
	ip := u.Query().Get("ip")
	if ip == "" {
		parts := strings.Split(u.Path, "/")
		for i := 0; i+1 < len(parts); i++ {
			if parts[i] == "ip" {
				ip, _ = url.PathUnescape(parts[i+1])
				break
			}
		}
	}
	a := net.ParseIP(ip)
	switch {
	case a == nil:
		return ""
	case a.To4() != nil:
		return "tcp4"
	default:
		return "tcp6"
	}
}
