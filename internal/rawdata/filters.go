// Package rawdata keeps the CLI and the server on the same read-only filter list.
package rawdata

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
)

const Datasets = "snapshots payouts search market changes experiments"

func Validate(dataset string, values url.Values) error {
	if !slices.Contains(strings.Fields(Datasets), dataset) {
		return fmt.Errorf("unknown raw dataset %q (choose from %s)", dataset, Datasets)
	}
	for k, v := range values {
		if len(v) != 1 || strings.TrimSpace(v[0]) == "" {
			return fmt.Errorf("supply one non-empty value for %s", k)
		}
		switch k {
		case "days", "since", "until", "limit", "offset":
			continue
		case "template":
			if dataset != "payouts" {
				continue
			}
		case "query":
			if dataset == "search" || dataset == "experiments" {
				continue
			}
		case "workspace":
			if dataset == "market" {
				continue
			}
		}
		return fmt.Errorf("%s is not a filter for %s", k, dataset)
	}
	if values.Has("days") && values.Has("since") {
		return fmt.Errorf("pass days or since, not both")
	}
	return nil
}
