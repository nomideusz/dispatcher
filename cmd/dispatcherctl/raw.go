package main

import (
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"

	"dispatcher/internal/rawdata"
)

func parseRawCommand(args []string, stderr io.Writer) (command, error) {
	f := flag.NewFlagSet("raw", flag.ContinueOnError)
	f.SetOutput(stderr)
	for _, key := range []string{"template", "query", "workspace", "days", "since", "until", "limit", "offset"} {
		f.String(key, "", "filter by "+key)
	}
	positional, err := parseInterspersed(f, args)
	if err != nil {
		return command{}, err
	}
	if len(positional) != 1 {
		return command{}, fmt.Errorf("raw requires one dataset (%s)", rawdata.Datasets)
	}
	q := url.Values{}
	f.Visit(func(arg *flag.Flag) { q.Set(arg.Name, arg.Value.String()) })
	if err := rawdata.Validate(positional[0], q); err != nil {
		return command{}, err
	}
	path := "/api/raw/" + positional[0]
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	return command{method: http.MethodGet, path: path, requiresAuth: true}, nil
}

// Accept flags on either side of the dataset name.
func parseInterspersed(flags *flag.FlagSet, args []string) ([]string, error) {
	var positional []string
	for {
		if err := flags.Parse(args); err != nil {
			return nil, err
		}
		args = flags.Args()
		if len(args) == 0 {
			return positional, nil
		}
		positional = append(positional, args[0])
		args = args[1:]
	}
}
