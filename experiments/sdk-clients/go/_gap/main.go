// Command gap is expected NOT to compile. It names the services the blog says
// "come in later releases" (Storage, Edge Functions, Realtime) on the composed
// client; GO02 records the compiler's answer. The underscore directory keeps it
// out of `go build ./...`.
package main

import "github.com/supabase/supabase-go"

func main() {
	client, _ := supabase.New("https://example.supabase.co", "sb_publishable_x")
	_ = client.Storage()
	_ = client.Functions()
	_ = client.Realtime()
}
