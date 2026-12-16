package ytdlp

import (
	"sort"
	"strings"
)

// Caption is one set of captions a streamed video offers, as WebVTT.
type Caption struct {
	Key   string // "en" for the creator's own, "auto:en-orig" for YouTube's
	Lang  string // "en"
	Label string // what the player's CC menu shows
	URL   string
}

type subEntry struct {
	Ext  string `json:"ext"`
	URL  string `json:"url"`
	Name string `json:"name"`
}

// captions picks what to offer from yt-dlp's subtitles (the creator's) and
// automatic_captions (YouTube's speech recognition, plus a machine
// translation into every language there is). The creator's come first,
// all of them. Of YouTube's: the one in the language spoken ("-orig"), and
// translations into the languages in want only, where the creator gave
// none, or the menu would list a hundred and fifty.
func captions(info map[string]any, want []string) []Caption {
	var out []Caption
	own := map[string]bool{}
	for lang, e := range subMap(info["subtitles"]) {
		if lang == "live_chat" {
			continue
		}
		if c, ok := vtt(e); ok {
			out = append(out, Caption{Key: lang, Lang: base(lang), Label: label(c.Name, lang), URL: c.URL})
			own[base(lang)] = true
		}
	}
	rank := func(lang string) int {
		for i, w := range want {
			if base(lang) == base(w) {
				return i
			}
		}
		return len(want)
	}
	sort.Slice(out, func(i, j int) bool {
		if a, b := rank(out[i].Key), rank(out[j].Key); a != b {
			return a < b
		}
		return out[i].Key < out[j].Key
	})

	var auto []Caption
	spoken := ""
	autos := subMap(info["automatic_captions"])
	for lang, e := range autos {
		if strings.HasSuffix(lang, "-orig") {
			if c, ok := vtt(e); ok {
				spoken = base(strings.TrimSuffix(lang, "-orig"))
				auto = append(auto, Caption{Key: "auto:" + lang, Lang: spoken,
					Label: label(c.Name, spoken) + " (auto)", URL: c.URL})
			}
		}
	}
	for _, w := range want {
		w = base(w)
		if w == "" || own[w] || w == spoken {
			continue
		}
		if c, ok := vtt(autos[w]); ok {
			auto = append(auto, Caption{Key: "auto:" + w, Lang: w,
				Label: label(c.Name, w) + " (auto-translated)", URL: c.URL})
		}
	}
	return append(out, auto...)
}

func subMap(v any) map[string][]subEntry {
	out := map[string][]subEntry{}
	m, _ := v.(map[string]any)
	for lang, raw := range m {
		list, _ := raw.([]any)
		for _, x := range list {
			e, _ := x.(map[string]any)
			ext, _ := e["ext"].(string)
			u, _ := e["url"].(string)
			name, _ := e["name"].(string)
			out[lang] = append(out[lang], subEntry{ext, u, name})
		}
	}
	return out
}

func vtt(es []subEntry) (subEntry, bool) {
	for _, e := range es {
		if e.Ext == "vtt" && strings.HasPrefix(e.URL, "https://") {
			return e, true
		}
	}
	return subEntry{}, false
}

func base(lang string) string {
	lang, _, _ = strings.Cut(lang, "-")
	return strings.ToLower(lang)
}

func label(name, lang string) string {
	name = strings.TrimSuffix(strings.TrimSpace(name), " (Original)")
	if name == "" {
		return lang
	}
	return name
}
