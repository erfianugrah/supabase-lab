// Command sdkclients drives the Supabase Go SDK (alpha) against one hosted
// project for the sdk-clients experiment (GO01, GO02). The TypeScript harness
// in ../tests provisions the project and the practice_logs table, then runs
// this program with the project URL and keys in its environment:
//
//	SDK_URL, SDK_PUBLISHABLE_KEY, SDK_SECRET_KEY, SDK_RUN
//
// Subcommands: main (GO01), expiry (GO01 expired token), storage (GO02).
// Every result is one JSON object on stdout; the harness parses the lines that
// start with "{". Tokens and keys are never printed.
package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/supabase/supabase-go"
	"github.com/supabase/supabase-go/auth"
	"github.com/supabase/supabase-go/core/configuration"
	"github.com/supabase/supabase-go/postgrest"
)

type practiceLog struct {
	UserID  string `json:"user_id"`
	Piece   string `json:"piece"`
	Minutes int    `json:"minutes"`
}

// counter records "<METHOD> <path>" per request so a check can state how many
// requests the SDK sent (JWKS fetches, server verifications, writes).
type counter struct {
	mu   sync.Mutex
	hits map[string]int
	base http.RoundTripper
}

func newCounter() *counter { return &counter{hits: map[string]int{}, base: http.DefaultTransport} }

func (c *counter) RoundTrip(r *http.Request) (*http.Response, error) {
	c.mu.Lock()
	c.hits[r.Method+" "+r.URL.Path]++
	c.mu.Unlock()
	return c.base.RoundTrip(r)
}

func (c *counter) snapshot() map[string]int {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]int, len(c.hits))
	for k, v := range c.hits {
		out[k] = v
	}
	return out
}

func (c *counter) reset() {
	c.mu.Lock()
	c.hits = map[string]int{}
	c.mu.Unlock()
}

func (c *counter) total(prefix string) int {
	n := 0
	for k, v := range c.snapshot() {
		if strings.Contains(k, prefix) {
			n += v
		}
	}
	return n
}

func emit(id string, fields map[string]any) {
	fields["id"] = id
	b, _ := json.Marshal(fields)
	fmt.Println(string(b))
}

// classify names an error the way a caller branching on it would see it.
func classify(err error) map[string]any {
	if err == nil {
		return map[string]any{"error": ""}
	}
	out := map[string]any{"error": err.Error()}
	for name, sentinel := range map[string]error{
		"ErrExpiredJWT":       auth.ErrExpiredJWT,
		"ErrInvalidSignature": auth.ErrInvalidSignature,
		"ErrMalformedJWT":     auth.ErrMalformedJWT,
		"ErrNotYetValidJWT":   auth.ErrNotYetValidJWT,
		"ErrMissingJWT":       auth.ErrMissingJWT,
	} {
		if errors.Is(err, sentinel) {
			out["sentinel"] = name
		}
	}
	var ae *auth.Error
	if errors.As(err, &ae) {
		out["auth_http"] = ae.HTTPStatus
		out["auth_code"] = ae.Code
	}
	var pe *postgrest.Error
	if errors.As(err, &pe) {
		out["pg_http"] = pe.HTTPStatus
		out["pg_code"] = pe.Code
		out["pg_message"] = pe.Message
	}
	return out
}

func must(err error, what string) {
	if err != nil {
		emit("fatal", map[string]any{"step": what, "error": err.Error()})
		os.Exit(1)
	}
}

func env(k string) string {
	v := os.Getenv(k)
	if v == "" {
		emit("fatal", map[string]any{"step": "env", "error": k + " not set"})
		os.Exit(1)
	}
	return v
}

type clients struct {
	url                    string
	adminC, pubC           *counter
	admin, pub             *supabase.Client
	publishable, secretKey string
}

func newClients() *clients {
	c := &clients{url: env("SDK_URL"), publishable: env("SDK_PUBLISHABLE_KEY"), secretKey: env("SDK_SECRET_KEY"), adminC: newCounter(), pubC: newCounter()}
	var err error
	c.admin, err = supabase.New(c.url, c.secretKey, configuration.WithHTTPClient(&http.Client{Transport: c.adminC, Timeout: 30 * time.Second}))
	must(err, "new admin client")
	c.pub, err = supabase.New(c.url, c.publishable, configuration.WithHTTPClient(&http.Client{Transport: c.pubC, Timeout: 30 * time.Second}))
	must(err, "new publishable client")
	return c
}

func decodeJWT(tok string) (header, payload map[string]any) {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return nil, nil
	}
	dec := func(s string) map[string]any {
		b, _ := base64.RawURLEncoding.DecodeString(s)
		m := map[string]any{}
		_ = json.Unmarshal(b, &m)
		return m
	}
	return dec(parts[0]), dec(parts[1])
}

func b64(m map[string]any) string {
	b, _ := json.Marshal(m)
	return base64.RawURLEncoding.EncodeToString(b)
}

func createUser(ctx context.Context, c *clients, email, password string) string {
	res, err := c.admin.Auth().Admin().CreateUser(ctx, auth.UserAttributes{Email: email, Password: password, EmailConfirm: true})
	must(err, "admin create user "+email)
	return res.User().ID()
}

func signIn(ctx context.Context, c *clients, email, password string) (*auth.Session, string) {
	res, err := c.pub.Auth().SignInWithPasswordByEmail(ctx, email, password)
	must(err, "sign in "+email)
	tok, err := res.Session().AccessToken(ctx)
	must(err, "access token")
	return res.Session(), tok
}

func selectAs(ctx context.Context, cl *postgrest.Client, token string, filterUser string) map[string]any {
	q := postgrest.From[practiceLog]("practice_logs").Select("user_id, piece, minutes")
	if filterUser != "" {
		q = q.Eq("user_id", filterUser)
	}
	var opts []postgrest.Option
	if token != "" {
		opts = append(opts, postgrest.WithAccessTokenProvider(func(context.Context) (string, error) { return token, nil }))
	}
	rows, resp, err := postgrest.Collect(ctx, cl, q, opts...)
	out := classify(err)
	owners := map[string]int{}
	for _, r := range rows {
		owners[r.UserID]++
	}
	out["rows"] = len(rows)
	out["owners"] = owners
	out["http"] = resp.HTTPStatus
	return out
}

func runMain(ctx context.Context) {
	c := newClients()
	run := env("SDK_RUN")
	pw := "Pw-" + run + "-Aa1!x"
	emailA, emailB := "go01-a-"+run+"@example.com", "go01-b-"+run+"@example.com"

	// 1. Auth Admin creates two users (secret key, no confirmation email).
	idA, idB := createUser(ctx, c, emailA, pw), createUser(ctx, c, emailB, pw)
	emit("GO01-admin-create", map[string]any{"users": 2, "ids_distinct": idA != idB, "admin_requests": c.adminC.snapshot()})

	// 2. Password sign-in through the publishable key.
	sessA, tokA := signIn(ctx, c, emailA, pw)
	_, tokB := signIn(ctx, c, emailB, pw)
	hA, pA := decodeJWT(tokA)
	life := int(pA["exp"].(float64) - pA["iat"].(float64))
	emit("GO01-signin", map[string]any{
		"alg": hA["alg"], "kid_present": hA["kid"] != nil, "typ": hA["typ"], "lifetime_s": life,
		"sub_matches_admin_id": pA["sub"] == idA, "role": pA["role"], "aal": pA["aal"],
		"refresh_token_len_gt0": len(sessA.RefreshToken()) > 0,
	})

	// 3. Seed rows through the SDK with the secret key (bypasses RLS; the
	// harness cross-checks the counts with SQL).
	_, err := postgrest.Execute(ctx, c.admin.Database(), postgrest.From[practiceLog]("practice_logs").Insert(
		practiceLog{idA, "Prelude in C", 30}, practiceLog{idA, "Etude 1", 20}, practiceLog{idB, "Scales", 15}))
	emit("GO01-seed", map[string]any{"inserted": 3, "error": fmt.Sprint(err)})

	// 4. GetClaims. A dedicated verifier client with its own counter shows how
	// many network requests verification costs.
	vc := newCounter()
	verifier, err := supabase.New(c.url, c.publishable, configuration.WithHTTPClient(&http.Client{Transport: vc, Timeout: 30 * time.Second}))
	must(err, "verifier")
	const n = 25
	var last *auth.GetClaimsResult
	var firstErr error
	for i := 0; i < n; i++ {
		r, e := verifier.Auth().GetClaims(ctx, tokA)
		if e != nil && firstErr == nil {
			firstErr = e
		}
		last = r
	}
	fields := map[string]any{"calls": n, "requests": vc.snapshot(), "jwks_fetches": vc.total("jwks.json"), "server_verifications": vc.total("/auth/v1/user")}
	if last != nil {
		fields["sub_matches"] = last.Claims().Subject() == idA
		fields["email_matches"] = last.Claims().Email() == emailA
		fields["role"] = last.Claims().Role()
		fields["header_alg"] = last.Header().Algorithm()
		fields["header_kid_present"] = last.Header().KeyID() != ""
		fields["expires_in_s"] = int(time.Until(last.Claims().ExpiresAt()).Seconds())
	}
	for k, v := range classify(firstErr) {
		fields[k] = v
	}
	emit("GO01-claims-valid", fields)

	// 5. Tampered tokens. Each variant on the same verifier; request deltas show
	// whether the SDK decided locally or asked the Auth server.
	parts := strings.Split(tokA, ".")
	_, pB := decodeJWT(tokB)
	forgedPayload := map[string]any{}
	for k, v := range pA {
		forgedPayload[k] = v
	}
	forgedPayload["sub"] = pB["sub"]
	// flipMid changes a character in the middle of the signature, so the decoded
	// bytes change. flipTrailing changes only the last character's unused low
	// bits (an ES256 signature is 64 bytes = 86 base64url characters, the last
	// carrying 2 data bits and 4 padding bits), so the decoded bytes stay the same.
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	swap := func(s string, i int, xor int) string {
		v := strings.IndexByte(alphabet, s[i])
		return s[:i] + string(alphabet[v^xor]) + s[i+1:]
	}
	flipMid := func(s string) string { return swap(s, 20, 1) }
	flipTrailing := func(s string) string { return swap(s, len(s)-1, 1) }
	sameBytes := func(a, b string) bool {
		x, _ := base64.RawURLEncoding.DecodeString(a)
		y, _ := base64.RawURLEncoding.DecodeString(b)
		return bytes.Equal(x, y)
	}
	hs256 := map[string]any{"alg": "HS256", "typ": "JWT"}
	noneH := map[string]any{"alg": "none", "typ": "JWT"}
	if kid, ok := hA["kid"]; ok {
		noneH["kid"] = kid
	}
	variants := []struct{ name, tok string }{
		{"payload-sub-swapped", parts[0] + "." + b64(forgedPayload) + "." + parts[2]},
		{"signature-middle-char-flipped", parts[0] + "." + parts[1] + "." + flipMid(parts[2])},
		{"signature-trailing-bits-only", parts[0] + "." + parts[1] + "." + flipTrailing(parts[2])},
		{"signature-stripped", parts[0] + "." + parts[1] + "."},
		{"alg-none", b64(noneH) + "." + parts[1] + "."},
		{"alg-hs256-no-kid-garbage-sig", b64(hs256) + "." + parts[1] + "." + base64.RawURLEncoding.EncodeToString([]byte("not a signature"))},
		{"not-a-jwt", "abc.def"},
		{"empty", ""},
	}
	for _, v := range variants {
		before := vc.snapshot()
		_, e := verifier.Auth().GetClaims(ctx, v.tok)
		after := vc.snapshot()
		delta := map[string]int{}
		for k, val := range after {
			if val-before[k] > 0 {
				delta[k] = val - before[k]
			}
		}
		f := classify(e)
		f["variant"] = v.name
		f["accepted"] = e == nil
		f["requests_sent"] = delta
		if v.name == "signature-trailing-bits-only" {
			f["signature_string_differs"] = parts[2] != flipTrailing(parts[2])
			f["decoded_signature_bytes_identical"] = sameBytes(parts[2], flipTrailing(parts[2]))
		}
		emit("GO01-claims-tampered", f)
		// Control: the same token straight at PostgREST through the SDK.
		if v.tok != "" {
			ctl := selectAs(ctx, c.pub.Database(), v.tok, "")
			ctl["variant"] = v.name
			emit("GO01-rest-tampered", ctl)
		}
	}

	// 6. RLS-governed selects.
	cases := []struct {
		name, token, filter string
		client              *supabase.Client
	}{
		{"user-a", tokA, "", c.pub},
		{"user-b", tokB, "", c.pub},
		{"user-a-filters-b", tokA, idB, c.pub},
		{"no-token-publishable-only", "", "", c.pub},
		{"secret-key-control", "", "", c.admin},
	}
	for _, cs := range cases {
		f := selectAs(ctx, cs.client.Database(), cs.token, cs.filter)
		f["case"] = cs.name
		f["is_a"] = idA
		f["is_b"] = idB
		// replace raw ids with labels so output carries no uuids
		if o, ok := f["owners"].(map[string]int); ok {
			labelled := map[string]int{}
			for k, v := range o {
				switch k {
				case idA:
					labelled["A"] = v
				case idB:
					labelled["B"] = v
				default:
					labelled[k] = v
				}
			}
			f["owners"] = labelled
		}
		delete(f, "is_a")
		delete(f, "is_b")
		emit("GO01-rls-select", f)
	}

	// 7. Go SDK guard check (extra): a Delete/Update with no filter. The
	// builder compiles (QueryBuilder embeds FilterBuilder); run it on a scratch
	// table through the secret key and see whether a request is sent and rows go.
	ac := newCounter()
	scratch, err := supabase.New(c.url, c.secretKey, configuration.WithHTTPClient(&http.Client{Transport: ac, Timeout: 30 * time.Second}))
	must(err, "scratch")
	type scratchRow struct {
		Note string `json:"note"`
	}
	_, e1 := postgrest.Execute(ctx, scratch.Database(), postgrest.From[scratchRow]("go_scratch").Insert(scratchRow{"a"}, scratchRow{"b"}, scratchRow{"c"}))
	ac.reset()
	_, e2 := postgrest.Execute(ctx, scratch.Database(), postgrest.From[scratchRow]("go_scratch").Update(map[string]any{"note": "x"}))
	updReq := ac.snapshot()
	ac.reset()
	_, e3 := postgrest.Execute(ctx, scratch.Database(), postgrest.From[scratchRow]("go_scratch").Delete())
	delReq := ac.snapshot()
	emit("GO01-unfiltered-writes", map[string]any{"insert_error": fmt.Sprint(e1), "update_error": fmt.Sprint(e2), "update_requests": updReq, "delete_error": fmt.Sprint(e3), "delete_requests": delReq})

	// Totals for the run.
	emit("GO01-requests-total", map[string]any{"admin": c.adminC.snapshot(), "publishable": c.pubC.snapshot(), "verifier": vc.snapshot()})
}

// runExpiry signs a user in, waits for the token's own exp to pass and checks
// the three ways to refuse it. The harness lowered the project's JWT expiry
// beforehand and passes the user via SDK_EXP_EMAIL / SDK_EXP_PASSWORD.
func runExpiry(ctx context.Context) {
	c := newClients()
	email, pw := env("SDK_EXP_EMAIL"), env("SDK_EXP_PASSWORD")
	res, err := c.pub.Auth().SignInWithPasswordByEmail(ctx, email, pw)
	must(err, "sign in")
	tok, err := res.Session().AccessToken(ctx)
	must(err, "token")
	_, p := decodeJWT(tok)
	exp := time.Unix(int64(p["exp"].(float64)), 0)
	lifetime := int(p["exp"].(float64) - p["iat"].(float64))
	// While valid: control.
	vc := newCounter()
	verifier, err := supabase.New(c.url, c.publishable, configuration.WithHTTPClient(&http.Client{Transport: vc}))
	must(err, "verifier")
	_, eValid := verifier.Auth().GetClaims(ctx, tok)
	emit("GO01-expiry-before", map[string]any{"lifetime_s": lifetime, "get_claims_error": fmt.Sprint(eValid), "remaining_s": int(time.Until(exp).Seconds())})
	// The user owns one row, so a 200 with rows=1 shows PostgREST still treated
	// the expired token as that user; a 401 shows it refused it.
	sub, _ := p["sub"].(string)
	_, err = postgrest.Execute(ctx, c.admin.Database(), postgrest.From[practiceLog]("practice_logs").Insert(practiceLog{sub, "Expiry", 1}))
	must(err, "seed expiry row")
	// Control while the token is still valid: the same select must see the row,
	// otherwise a rows=0 answer after expiry would prove nothing.
	pre := selectAs(ctx, c.pub.Database(), tok, "")
	pre["remaining_s"] = int(time.Until(exp).Seconds())
	delete(pre, "owners")
	emit("GO01-expiry-rest-before", pre)
	// PostgREST may cache a token it has already accepted, which would make the
	// post-expiry answers above reflect that cache. Tokens signed in now but
	// presented to PostgREST for the first time after their own exp show the
	// uncached behaviour: one fresh token per probe point.
	pasts := []int{3, 10, 20, 30, 45, 70}
	fresh := make([]string, len(pasts))
	freshExp := make([]time.Time, len(pasts))
	for i := range pasts {
		fres, ferr := c.pub.Auth().SignInWithPasswordByEmail(ctx, email, pw)
		must(ferr, "fresh sign in")
		ft, ferr := fres.Session().AccessToken(ctx)
		must(ferr, "fresh token")
		_, fp := decodeJWT(ft)
		fresh[i] = ft
		freshExp[i] = time.Unix(int64(fp["exp"].(float64)), 0)
	}
	for i, past := range pasts {
		if wait := time.Until(exp.Add(time.Duration(past) * time.Second)); wait > 0 {
			time.Sleep(wait)
		}
		vc.reset()
		_, eClaims := verifier.Auth().GetClaims(ctx, tok)
		f := classify(eClaims)
		f["requests_sent"] = vc.snapshot()
		f["past_exp_s"] = int(time.Since(exp).Seconds())
		emit("GO01-expiry-get-claims", f)
		_, eUser := verifier.Auth().GetUser(ctx, tok)
		g := classify(eUser)
		g["past_exp_s"] = int(time.Since(exp).Seconds())
		emit("GO01-expiry-get-user", g)
		rest := selectAs(ctx, c.pub.Database(), tok, "")
		rest["past_exp_s"] = int(time.Since(exp).Seconds())
		delete(rest, "owners")
		emit("GO01-expiry-rest", rest)
		fr := selectAs(ctx, c.pub.Database(), fresh[i], "")
		fr["past_exp_s"] = int(time.Since(freshExp[i]).Seconds())
		delete(fr, "owners")
		emit("GO01-expiry-rest-fresh", fr)
	}
}

// runStorage is GO02: what the Go SDK covers of Storage (nothing at this tag)
// and the net/http fallback with the user token.
func runStorage(ctx context.Context) {
	c := newClients()
	run := env("SDK_RUN")
	pw := "Pw-" + run + "-Aa1!x"
	emailA, emailB := "go02-a-"+run+"@example.com", "go02-b-"+run+"@example.com"
	idA := createUser(ctx, c, emailA, pw)
	_ = createUser(ctx, c, emailB, pw)
	_, tokA := signIn(ctx, c, emailA, pw)
	_, tokB := signIn(ctx, c, emailB, pw)
	hc := &http.Client{Timeout: 30 * time.Second}
	do := func(method, path, token, ctype string, body []byte) (int, string) {
		u, _ := url.JoinPath(c.url, path)
		req, _ := http.NewRequestWithContext(ctx, method, u, bytes.NewReader(body))
		req.Header.Set("apikey", c.publishable)
		req.Header.Set("Authorization", "Bearer "+token)
		if ctype != "" {
			req.Header.Set("Content-Type", ctype)
		}
		resp, err := hc.Do(req)
		if err != nil {
			return 0, err.Error()
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 400))
		return resp.StatusCode, string(b)
	}
	obj := "storage/v1/object/go02/" + idA + "/a.txt"
	label := func(s string) string { return strings.ReplaceAll(s, idA, "<A>") }
	st1, b1 := do(http.MethodPost, obj, tokA, "text/plain", []byte("owner upload "+run))
	emit("GO02-upload-owner", map[string]any{"http": st1, "body": label(b1)})
	st2, b2 := do(http.MethodPost, "storage/v1/object/go02/"+idA+"/b.txt", tokB, "text/plain", []byte("other upload "+run))
	emit("GO02-upload-other-into-owner-folder", map[string]any{"http": st2, "body": label(b2)})
	st3, b3 := do(http.MethodGet, obj, tokA, "", nil)
	emit("GO02-download-owner", map[string]any{"http": st3, "body": label(b3)})
	st4, b4 := do(http.MethodGet, obj, tokB, "", nil)
	emit("GO02-download-other", map[string]any{"http": st4, "body": label(b4)})
	st5, b5 := do(http.MethodPost, "storage/v1/object/list/go02", tokB, "application/json", []byte(`{"prefix":"`+idA+`"}`))
	emit("GO02-list-other", map[string]any{"http": st5, "body": label(b5)})
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: sdkclients main|expiry|storage")
		os.Exit(2)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	switch os.Args[1] {
	case "main":
		runMain(ctx)
	case "expiry":
		runExpiry(ctx)
	case "storage":
		runStorage(ctx)
	default:
		fmt.Fprintln(os.Stderr, "unknown subcommand")
		os.Exit(2)
	}
}
