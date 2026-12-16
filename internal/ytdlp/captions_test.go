package ytdlp

import (
	"strings"
	"testing"
)

func TestCaptions(t *testing.T) {
	info := decode(t, `{
	  "subtitles": {
	    "fr": [{"ext": "json3", "url": "https://x/fr.json"}, {"ext": "vtt", "url": "https://x/fr.vtt", "name": "French"}],
	    "en-US": [{"ext": "vtt", "url": "https://x/en.vtt", "name": "English (United States)"}],
	    "live_chat": [{"ext": "vtt", "url": "https://x/chat"}]
	  },
	  "automatic_captions": {
	    "ko-orig": [{"ext": "vtt", "url": "https://x/ko.vtt", "name": "Korean (Original)"}],
	    "ko": [{"ext": "vtt", "url": "https://x/ko-t.vtt", "name": "Korean"}],
	    "en": [{"ext": "vtt", "url": "https://x/en-t.vtt", "name": "English"}],
	    "es": [{"ext": "vtt", "url": "https://x/es-t.vtt", "name": "Spanish"}],
	    "de": [{"ext": "vtt", "url": "https://x/de-t.vtt", "name": "German"}]
	  }
	}`)
	var got []string
	for _, c := range captions(info, []string{"en", "es"}) {
		got = append(got, c.Key+"|"+c.Lang+"|"+c.Label)
	}
	want := []string{
		"en-US|en|English (United States)", // the creator's, wanted language first
		"fr|fr|French",
		"auto:ko-orig|ko|Korean (auto)",        // what is spoken
		"auto:es|es|Spanish (auto-translated)", // en: the creator gave one already
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if len(captions(map[string]any{}, nil)) != 0 {
		t.Error("no captions should give none")
	}
}
