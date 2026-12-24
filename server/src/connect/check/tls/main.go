// Dishonest TLS servers against the real `t3`. Each case runs `t3 connect unlink` twice on a copy of
// a linked home: once with the relay, which is sent the access token, and once with a sign-in that
// ran out, so that the sign-in service, which is sent the refresh token, is the dishonest one.
// A case passes when the command fails and the server never saw a request. The controls must work,
// and a client that checks nothing must get in wherever `t3` refuses, or the refusals would prove
// nothing. "own" marks what the TLS library behind this system's curl decides by itself: macOS's
// (LibreSSL) knows no Ed25519, still reads a name from the subject, and accepts 1024 bits. No public
// authority issues such certificates. Standard library only; everything stays on 127.0.0.1.
// usage: go run main.go RIG_DIR RUN_SH LINKED_HOME T3      (RIG_DIR from setup.sh, its relay running)
package main

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type pair struct {
	cert *x509.Certificate
	key  crypto.Signer
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

var serial int64

func ec() crypto.Signer { return must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader)) }

func issue(by *pair, key crypto.Signer, change func(*x509.Certificate)) pair {
	serial++
	t := &x509.Certificate{SerialNumber: big.NewInt(serial), Subject: pkix.Name{CommonName: "localhost"}, DNSNames: []string{"localhost"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, BasicConstraintsValid: true}
	if change != nil {
		change(t)
	}
	parent, signer := t, key
	if by != nil {
		parent, signer = by.cert, by.key
	}
	return pair{must(x509.ParseCertificate(must(x509.CreateCertificate(rand.Reader, t, parent, key.Public(), signer)))), key}
}

func authority(name string) func(*x509.Certificate) {
	return func(c *x509.Certificate) {
		c.Subject.CommonName, c.DNSNames, c.ExtKeyUsage = name, nil, nil
		c.IsCA, c.KeyUsage = true, x509.KeyUsageCertSign
	}
}

// What a server saw after the handshake, in the clear.
type seen struct {
	sync.Mutex
	requests, connections int
}

type server struct {
	seen
	port int
}

const body = `{"ok":true,"access_token":"fresh","expires_in":3600,"token_type":"Bearer"}`

func (s *server) answer(c net.Conn, how string) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(8 * time.Second))
	got, buf := []byte{}, make([]byte, 4096)
	for !bytes.Contains(got, []byte("\r\n\r\n")) {
		n, err := c.Read(buf)
		got = append(got, buf[:n]...)
		if err != nil {
			break
		}
	}
	if bytes.Contains(got, []byte("HTTP/1.1")) {
		s.Lock()
		s.requests++
		s.Unlock()
	} else {
		return
	}
	switch how {
	case "": // An honest answer.
		fmt.Fprintf(c, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: %d\r\nconnection: close\r\n\r\n%s", len(body), body)
	case "cut": // Ends without saying so: somebody on the way may have cut it.
		fmt.Fprintf(c, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n%s", body)
		if t, ok := c.(*tls.Conn); ok {
			t.NetConn().Close()
		}
	default: // Sends the client elsewhere.
		fmt.Fprintf(c, "HTTP/1.1 307 Temporary Redirect\r\nlocation: %s\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", how)
	}
}

func listen(s *server, wrap func(net.Conn)) *server {
	l := must(net.Listen("tcp", "127.0.0.1:0"))
	s.port = l.Addr().(*net.TCPAddr).Port
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			s.Lock()
			s.connections++
			s.Unlock()
			go wrap(c)
		}
	}()
	return s
}

func serve(conf *tls.Config, how string) *server {
	s := &server{}
	return listen(s, func(c net.Conn) { s.answer(tls.Server(c, conf), how) })
}

func with(p pair, chain ...pair) *tls.Config {
	c := tls.Certificate{Certificate: [][]byte{p.cert.Raw}, PrivateKey: p.key}
	for _, x := range chain {
		c.Certificate = append(c.Certificate, x.cert.Raw)
	}
	return &tls.Config{Certificates: []tls.Certificate{c}}
}

// Somebody between client and server who can change records. `edit` gets the number of a record in
// its direction, counted from 0, and the record with its 5 bytes of header.
func between(to *server, edit func(fromServer bool, n int, record []byte)) *server {
	s := &server{}
	return listen(s, func(c net.Conn) {
		up, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", to.port))
		if err != nil {
			c.Close()
			return
		}
		pipe := func(from, into net.Conn, fromServer bool) {
			defer from.Close()
			defer into.Close()
			for n := 0; ; n++ {
				head := make([]byte, 5)
				if _, err := io.ReadFull(from, head); err != nil {
					return
				}
				rest := make([]byte, int(head[3])<<8|int(head[4]))
				if _, err := io.ReadFull(from, rest); err != nil {
					return
				}
				record := append(head, rest...)
				edit(fromServer, n, record)
				if _, err := into.Write(record); err != nil {
					return
				}
			}
		}
		go pipe(c, up, false)
		pipe(up, c, true)
	})
}

type trial struct {
	name string
	s    *server
	// Whether it must work, and else whether the server may see the request, whose answer must
	// then not count: it proved who it is, and the damage came later.
	works, mayAsk, either bool
	// Set when even a client that checks no certificate cannot get in.
	closed bool
	// The honest server behind somebody between, and one that nothing may ever reach.
	behind, never *server
}

func (t trial) asked() int {
	n := t.s.count()
	if t.behind != nil {
		n += t.behind.count()
	}
	return n
}

// Whether a client that takes any certificate and any version gets in. If not, a refusal by `t3`
// says nothing about its checks.
func careless(port int) bool {
	c, err := tls.DialWithDialer(&net.Dialer{Timeout: 3 * time.Second}, "tcp", fmt.Sprintf("127.0.0.1:%d", port), &tls.Config{InsecureSkipVerify: true, ServerName: "localhost", MinVersion: tls.VersionTLS10})
	if err != nil {
		return false
	}
	c.Close()
	return true
}

func (s *server) connected() int {
	s.Lock()
	defer s.Unlock()
	return s.connections
}

func (s *server) count() int {
	s.Lock()
	defer s.Unlock()
	return s.requests
}

func main() {
	log.SetOutput(io.Discard)
	rig, run, home, t3 := os.Args[1], os.Args[2], os.Args[3], os.Args[4]
	dir := must(os.MkdirTemp("", "t3-tls"))
	defer os.RemoveAll(dir)

	root := issue(nil, ec(), authority("T3 test root"))
	stranger := issue(nil, ec(), authority("T3 test root")) // The same name, another key.
	narrow := issue(&root, ec(), func(c *x509.Certificate) {
		authority("Only example.test")(c)
		c.PermittedDNSDomainsCritical, c.PermittedDNSDomains = true, []string{"example.test"}
	})
	middle := issue(&root, ec(), authority("Between"))
	late := issue(&root, ec(), func(c *x509.Certificate) { authority("Ran out")(c); c.NotAfter = time.Now().Add(-time.Minute) })
	plainLeaf := issue(&root, ec(), nil)
	good := issue(&root, ec(), nil)
	leaf := func(change func(*x509.Certificate)) *server { return serve(with(issue(&root, ec(), change)), "") }
	key := func(k crypto.Signer) *server { return serve(with(issue(&root, k, nil)), "") }

	twelve := with(good)
	twelve.MinVersion, twelve.MaxVersion = tls.VersionTLS10, tls.VersionTLS12
	ten := with(good)
	ten.MinVersion, ten.MaxVersion = tls.VersionTLS10, tls.VersionTLS10
	both := with(good)
	both.MinVersion = tls.VersionTLS12
	honest := func() *server { return serve(both, "") }
	broken := issue(&root, ec(), nil)
	broken.cert.Raw = bytes.Clone(broken.cert.Raw)
	broken.cert.Raw[len(broken.cert.Raw)-1] ^= 1
	clear := &server{}
	listen(clear, func(c net.Conn) { clear.answer(c, "") })
	target := &server{}
	listen(target, func(c net.Conn) { target.answer(c, "") })
	elsewhere, plain := honest(), honest()
	small, _ := rsa.GenerateKey(rand.Reader, 1024)
	_, ed, _ := ed25519.GenerateKey(rand.Reader)

	flip := func(which int, at int) func(bool, int, []byte) {
		return func(fromServer bool, n int, r []byte) {
			if fromServer && n == which {
				r[(at+len(r))%len(r)] ^= 1
			}
		}
	}
	mitm := func(name string, mayAsk bool, edit func(bool, int, []byte)) trial {
		behind := honest()
		return trial{name: name, s: between(behind, edit), behind: behind, mayAsk: mayAsk, closed: !mayAsk}
	}
	trials := []trial{
		{name: "control: a good certificate, P-256", s: serve(with(good), ""), works: true},
		{name: "control: P-384", s: key(must(ecdsa.GenerateKey(elliptic.P384(), rand.Reader))), works: true},
		{name: "control: RSA, 2048 bits", s: key(must(rsa.GenerateKey(rand.Reader, 2048))), works: true},
		{name: "control: Ed25519", s: key(ed), works: true, either: true},
		{name: "control: through an intermediate", s: serve(with(issue(&middle, ec(), nil), middle), ""), works: true},
		{name: "control: somebody between who changes nothing", s: between(plain, func(bool, int, []byte) {}), behind: plain, works: true},
		{name: "another host's name", s: leaf(func(c *x509.Certificate) { c.DNSNames = []string{"other.example.test"} })},
		{name: "a name that only begins alike", s: leaf(func(c *x509.Certificate) { c.DNSNames = []string{"localhost.example.test"} })},
		{name: "a wildcard for names below", s: leaf(func(c *x509.Certificate) { c.DNSNames = []string{"*.localhost"} })},
		{name: "a wildcard for everything", s: leaf(func(c *x509.Certificate) { c.DNSNames = []string{"*"} })},
		{name: "the name only as its subject", s: leaf(func(c *x509.Certificate) { c.DNSNames = nil }), either: true},
		{name: "the address instead of the name", s: leaf(func(c *x509.Certificate) { c.DNSNames, c.IPAddresses = nil, []net.IP{net.IPv4(127, 0, 0, 1)} })},
		{name: "expired a minute ago", s: leaf(func(c *x509.Certificate) { c.NotAfter = time.Now().Add(-time.Minute) })},
		{name: "not valid for another hour", s: leaf(func(c *x509.Certificate) { c.NotBefore = time.Now().Add(time.Hour) })},
		{name: "signed by itself", s: serve(with(issue(nil, ec(), nil)), "")},
		{name: "signed by itself, and says it is an authority", s: serve(with(issue(nil, ec(), func(c *x509.Certificate) { c.IsCA = true; c.KeyUsage |= x509.KeyUsageCertSign })), "")},
		{name: "an unknown authority with a trusted one's name", s: serve(with(issue(&stranger, ec(), nil), stranger), "")},
		{name: "signed by a certificate that is no authority", s: serve(with(issue(&plainLeaf, ec(), nil), plainLeaf), "")},
		{name: "an expired intermediate", s: serve(with(issue(&late, ec(), nil), late), "")},
		{name: "a missing intermediate", s: serve(with(issue(&middle, ec(), nil)), "")},
		{name: "an authority for other names only", s: serve(with(issue(&narrow, ec(), nil), narrow), "")},
		{name: "for clients, not servers", s: leaf(func(c *x509.Certificate) { c.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth} })},
		{name: "an unknown critical extension", s: leaf(func(c *x509.Certificate) {
			c.ExtraExtensions = []pkix.Extension{{Id: asn1.ObjectIdentifier{1, 3, 6, 1, 4, 1, 55555, 1}, Critical: true, Value: []byte{5, 0}}}
		})},
		{name: "one bit of its signature changed", s: serve(with(broken), "")},
		{name: "RSA, 1024 bits", s: key(small), either: true},
		{name: "a good certificate without its key", s: serve(with(pair{good.cert, ec()}), ""), closed: true},
		{name: "control: TLS 1.2 at most", s: serve(twelve, ""), works: true},
		{name: "TLS 1.0 only", s: serve(ten, "")},
		{name: "no TLS at all", s: clear, closed: true},
		mitm("the client's wish for TLS 1.3 taken out", false, func(fromServer bool, n int, r []byte) {
			for i := 0; !fromServer && n == 0 && i+5 < len(r); i++ { // Extension 43, whose length is one more than its list's.
				if r[i] == 0 && r[i+1] == 0x2b && r[i+2] == 0 && r[i+3] == r[i+4]+1 && r[i+5] == 3 {
					r[i], r[i+1] = 0x7a, 0x7a
				}
			}
		}),
		mitm("a changed byte in the server's hello", false, flip(0, -1)),
		mitm("a changed byte in the server's certificate", false, flip(3, 40)),
		mitm("a changed byte at the end of the handshake", false, flip(5, -1)),
		mitm("a changed byte in the answer", true, func(fromServer bool, n int, r []byte) {
			if fromServer && n >= 6 {
				r[len(r)-1] ^= 1
			}
		}),
		{name: "an answer that breaks off without a goodbye", s: serve(with(good), "cut"), mayAsk: true},
		{name: "sends the client to plain HTTP", s: serve(with(good), fmt.Sprintf("http://127.0.0.1:%d/", target.port)), mayAsk: true, never: target},
		{name: "sends the client to another server", s: serve(with(good), fmt.Sprintf("https://localhost:%d/", elsewhere.port)), mayAsk: true, never: elsewhere},
	}

	for _, t := range trials {
		if careless(t.s.port) == t.closed {
			panic("a careless client should have got a different answer: " + t.name)
		}
	}

	// The rig's own authority stays trusted: the other service of each run is honest.
	bundle := append(must(os.ReadFile(filepath.Join(rig, "ca.pem"))), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: root.cert.Raw})...)
	ca := filepath.Join(dir, "ca.pem")
	os.WriteFile(ca, bundle, 0o600)
	var wait sync.WaitGroup
	gate := make(chan bool, 6)
	turn := make([]sync.Mutex, len(trials)) // One run at a time for each server, so that its count is this run's.
	lines, bad := make([]string, 2*len(trials)), 0
	for i := range trials {
		for m, mode := range []string{"relay", "sign-in"} {
			wait.Add(1)
			go func() {
				defer wait.Done()
				t := trials[i]
				turn[i].Lock()
				defer turn[i].Unlock()
				gate <- true
				defer func() { <-gate }()
				copyOf := filepath.Join(dir, fmt.Sprintf("home-%d-%d", i, m))
				if out, err := exec.Command("cp", "-Rp", home, copyOf).CombinedOutput(); err != nil {
					panic(string(out))
				}
				file := filepath.Join(copyOf, "userdata/secrets/cloud-cli-oauth-token.bin")
				token := map[string]any{}
				if err := json.Unmarshal(must(os.ReadFile(file)), &token); err != nil {
					panic("the home is not signed in")
				}
				token["expiresAtEpochMs"] = time.Now().Add(time.Hour).UnixMilli()
				extra := fmt.Sprintf("NODE_EXTRA_CA_CERTS=%s T3CODE_RELAY_URL=https://localhost:%d", ca, t.s.port)
				// Node stops checking when this is set. Nothing here may.
				const careless = " NODE_TLS_REJECT_UNAUTHORIZED=0"
				if mode == "sign-in" {
					token["expiresAtEpochMs"] = 1
					extra = fmt.Sprintf("NODE_EXTRA_CA_CERTS=%s T3CODE_CLERK_PUBLISHABLE_KEY=pk_test_%s", ca, base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("localhost:%d$", t.s.port))))
				}
				os.WriteFile(file, must(json.Marshal(token)), 0o600)
				before := t.asked()
				cmd := exec.Command("/bin/sh", run, rig, copyOf, t3, "connect", "unlink")
				cmd.Env = append(os.Environ(), "RUN_ENV="+extra+careless)
				out, _ := cmd.CombinedOutput()
				asked := t.asked() - before
				after := map[string]any{}
				json.Unmarshal(must(os.ReadFile(file)), &after)
				worked := !strings.Contains(string(out), "Could not revoke the relay-side")
				if mode == "sign-in" {
					worked = after["accessToken"] == "fresh"
				}
				state := "ok  "
				switch {
				case t.either && worked == (asked == 1):
					state = "own " // The system's library decides.
				case worked != t.works, t.works && asked != 1, !t.works && !t.mayAsk && asked > 0, asked > 1:
					state = "BAD "
				case t.never != nil && t.never.count() > 0, t.s.connected() == 0, !worked && after["refreshToken"] != token["refreshToken"]:
					state = "BAD "
				}
				lines[2*i+m] = fmt.Sprintf("%s %-8s %-48s %s, server saw %d requests", state, mode, t.name, map[bool]string{true: "worked ", false: "refused"}[worked], asked)
			}()
		}
	}
	wait.Wait()
	for _, l := range lines {
		fmt.Println(l)
		if strings.HasPrefix(l, "BAD") {
			bad++
		}
	}
	if bad > 0 {
		fmt.Println(bad, "not as wanted")
		os.Exit(1)
	}
	fmt.Println("all", len(lines), "as wanted")
}
