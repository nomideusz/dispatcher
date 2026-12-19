package main

import (
	"crypto/sha256"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strings"
)

// Only the explanation survives the daily read. Never store or return the
// marketplace's variable values or full READMEs.
type copyEvidence struct {
	Sources    []string `json:"sources,omitempty"`
	Original   string   `json:"original,omitempty"` // Railway code
	OurSources []string `json:"ourSources,omitempty"`
	Variables  int      `json:"variables,omitempty"`
	Defaults   int      `json:"defaults,omitempty"`
	ReadmeRepo string   `json:"readmeRepo,omitempty"`
	SameReadme bool     `json:"sameReadme,omitempty"`
}

type copySignals struct {
	// Full source (including tag or digest) to corresponding GitHub repo.
	sources    map[string]string
	readmeRepo string
	readmeHash [32]byte
	services   []serviceSettings
}

type serviceSettings struct {
	keys     string
	owned    bool
	defaults map[string]string
}

var (
	ourRepoRe        = regexp.MustCompile(`(?i)^(?:(?:https?://)?github\.com/|git@github\.com:)?((?:two-workspaces|nomideusz)/[\w.-]+)/?$`)
	copyReadmeRepoRe = regexp.MustCompile(`(?i)\b(?:two-workspaces|nomideusz)/[\w.-]+`)
)

func readCopySignals(config json.RawMessage, readme string) copySignals {
	s := copySignals{sources: map[string]string{}, readmeRepo: copyReadmeRepoRe.FindString(readme)}
	if words := strings.Fields(readme); len(words) >= 100 {
		s.readmeHash = sha256.Sum256([]byte(strings.Join(words, " ")))
	}
	var c struct {
		Services map[string]json.RawMessage
	}
	if json.Unmarshal(config, &c) != nil {
		return s
	}
	for _, raw := range c.Services {
		var svc struct {
			Source    struct{ Repo, Image string }
			Variables map[string]json.RawMessage
		}
		if json.Unmarshal(raw, &svc) != nil {
			continue
		}
		m := ourRepoRe.FindStringSubmatch(strings.TrimSpace(svc.Source.Repo))
		if m != nil {
			repo := "github.com/" + m[1]
			s.sources[repo] = repo
		}
		image := strings.TrimSpace(svc.Source.Image)
		imageRepo := ourImageRepo(image)
		if imageRepo != "" {
			s.sources[image] = strings.TrimPrefix(imageRepo, "https://")
		}
		if len(svc.Variables) < 6 {
			continue
		}
		settings := serviceSettings{owned: m != nil || imageRepo != "", keys: strings.Join(slices.Sorted(maps.Keys(svc.Variables)), "\x00"), defaults: map[string]string{}}
		for key, v := range svc.Variables {
			var variable struct{ DefaultValue string }
			if json.Unmarshal(v, &variable) == nil && variable.DefaultValue != "" {
				settings.defaults[key] = variable.DefaultValue
			}
		}
		s.services = append(s.services, settings)
	}
	return s
}

func (s copySignals) firstRepo() string {
	for _, ref := range slices.Sorted(maps.Keys(s.sources)) {
		return s.sources[ref]
	}
	return ""
}

func repoKey(repo string) string {
	return strings.TrimSuffix(strings.ToLower(repo), ".git")
}

// Match only after the last page: the original is often several pages older.
// Index our own services and count how common each variable set is across
// the whole market. Stock database configs recur in thousands of listings.
type originalService struct {
	listing  *MarketTemplate
	settings serviceSettings
}

type copyIndex struct {
	repos     map[string][]*MarketTemplate
	readmes   map[[32]byte][]*MarketTemplate
	services  map[string][]originalService
	frequency map[string]int
}

func matchCopies(rows []MarketTemplate, signals map[string]copySignals, ours map[string]bool) {
	workspaces := ourMarketWorkspaces(rows, ours)
	idx := copyIndex{repos: map[string][]*MarketTemplate{}, readmes: map[[32]byte][]*MarketTemplate{},
		services: map[string][]originalService{}, frequency: map[string]int{}}
	for i := range rows {
		t := &rows[i]
		s := signals[t.ID]
		for _, svc := range s.services {
			idx.frequency[svc.keys]++
		}
		if !ours[t.ID] && !workspaces[t.WorkspaceID] {
			continue
		}
		for _, repo := range s.sources {
			key := repoKey(repo)
			idx.repos[key] = append(idx.repos[key], t)
		}
		for _, svc := range s.services {
			// Don't identify a whole stack by a third-party sidecar.
			if svc.owned || len(s.sources) == 0 {
				idx.services[svc.keys] = append(idx.services[svc.keys], originalService{t, svc})
			}
		}
		if s.readmeHash != [32]byte{} {
			idx.readmes[s.readmeHash] = append(idx.readmes[s.readmeHash], t)
		}
	}
	for i, t := range rows {
		if ours[t.ID] || workspaces[t.WorkspaceID] {
			continue
		}
		s := signals[t.ID]
		e := copyEvidence{Sources: slices.Sorted(maps.Keys(s.sources))}
		var original *MarketTemplate
		if len(e.Sources) > 0 {
			original = idx.directOriginal(t, s)
		} else {
			original, e = idx.suspect(t, s)
		}
		if original != nil {
			e.Original = original.Code
			e.OurSources = slices.Sorted(maps.Keys(signals[original.ID].sources))
		}
		if original != nil || len(e.Sources) > 0 {
			data, _ := json.Marshal(e)
			rows[i].CopyEvidence = string(data)
		}
	}
}

// A shared image can serve several templates. Name an original only when
// exactly one earlier listing uses that repo. Always report direct reuse.
func (idx copyIndex) directOriginal(t MarketTemplate, s copySignals) *MarketTemplate {
	var original *MarketTemplate
	for _, repo := range s.sources {
		for _, o := range idx.repos[repoKey(repo)] {
			if o.CreatedAt.IsZero() || !o.CreatedAt.Before(t.CreatedAt) {
				continue
			}
			if original != nil && original != o {
				return nil
			}
			original = o
		}
	}
	return original
}

func (idx copyIndex) suspect(t MarketTemplate, s copySignals) (*MarketTemplate, copyEvidence) {
	for _, o := range idx.readmes[s.readmeHash] {
		if !o.CreatedAt.IsZero() && o.CreatedAt.Before(t.CreatedAt) {
			return o, copyEvidence{SameReadme: true}
		}
	}
	var best *MarketTemplate
	var evidence copyEvidence
	for _, svc := range s.services {
		// Require a rare, exact set of at least six keys, two nonempty
		// matching defaults and either the same app or a README reference.
		if idx.frequency[svc.keys] > 3 {
			continue
		}
		for _, candidate := range idx.services[svc.keys] {
			o := candidate.listing
			if o.CreatedAt.IsZero() || !o.CreatedAt.Before(t.CreatedAt) {
				continue
			}
			name := marketKey(o.Name)
			if s.readmeRepo == "" && (name == "" || name != marketKey(t.Name)) {
				continue
			}
			count := 0
			for k, v := range svc.defaults {
				if v == candidate.settings.defaults[k] {
					count++
				}
			}
			if count >= 2 && count > evidence.Defaults {
				best = o
				evidence = copyEvidence{Variables: strings.Count(svc.keys, "\x00") + 1, Defaults: count, ReadmeRepo: s.readmeRepo}
			}
		}
	}
	return best, evidence
}

// A workspace can publish a new template before our hourly snapshots see it.
func ourMarketWorkspaces(rows []MarketTemplate, ours map[string]bool) map[string]bool {
	workspaces := map[string]bool{}
	for _, t := range rows {
		if ours[t.ID] && t.WorkspaceID != "" {
			workspaces[t.WorkspaceID] = true
		}
	}
	return workspaces
}

func marketCopies(rows []MarketTemplate, ours map[string]bool) (direct, suspected []marketCopy) {
	direct, suspected = []marketCopy{}, []marketCopy{}
	workspaces := ourMarketWorkspaces(rows, ours)
	for _, t := range rows {
		if ours[t.ID] || workspaces[t.WorkspaceID] || (t.OurRepo == "" && t.CopyEvidence == "") {
			continue
		}
		c := marketCopy{ID: t.ID, Name: t.Name, Code: t.Code, Creator: t.Creator, Repo: t.OurRepo,
			ActiveProjects: t.ActiveProjects, RecentProjects: t.RecentProjects, CreatedAt: t.CreatedAt}
		if t.CopyEvidence != "" {
			if err := json.Unmarshal([]byte(t.CopyEvidence), &c.copyEvidence); err != nil {
				continue
			}
		}
		if t.OurRepo != "" {
			direct = append(direct, c)
		} else if c.Original != "" {
			suspected = append(suspected, c)
		}
	}
	newest := func(a, b marketCopy) int { return b.CreatedAt.Compare(a.CreatedAt) }
	slices.SortFunc(direct, newest)
	slices.SortFunc(suspected, newest)
	return direct, suspected
}
