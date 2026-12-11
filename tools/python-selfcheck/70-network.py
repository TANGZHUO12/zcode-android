# 70 网络：只用回环地址（不依赖外网），验 socket、http 客户端和服务端、urllib、email、TLS 证书解析。

import email.utils
import http.client
import http.cookies
import http.server
import ipaddress
import socketserver
import ssl
import urllib.parse
import urllib.request

section("网络")


@check("socket：TCP 回环、UDP、超时、地址解析")
def network_socket():
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    port = server.getsockname()[1]
    try:
        client = socket.create_connection(("127.0.0.1", port), timeout=5)
        accepted, _ = server.accept()
        try:
            client.sendall(b"ping")
            eq(accepted.recv(4), b"ping")
            accepted.sendall(b"pong")
            eq(client.recv(4), b"pong")
            client.settimeout(0.1)
            raises(TimeoutError, lambda: client.recv(1))
        finally:
            accepted.close()
            client.close()
    finally:
        server.close()
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    udp.bind(("127.0.0.1", 0))
    try:
        sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sender.sendto(b"datagram", udp.getsockname())
            eq(udp.recvfrom(100)[0], b"datagram")
        finally:
            sender.close()
    finally:
        udp.close()
    eq(socket.gethostname() != "", True)
    eq(socket.getaddrinfo("127.0.0.1", 80)[0][0].name, "AF_INET")
    eq(ipaddress.ip_address("127.0.0.1").is_loopback, True)
    eq(str(ipaddress.ip_network("10.0.0.0/8").network_address), "10.0.0.0")


@check("HTTP 客户端和服务端（回环，不联网）")
def network_http():
    class Quiet(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/data":
                body = '{"ok": true, "值": "中"}'.encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_error(404)
        def log_message(self, *args):
            pass
    with socketserver.TCPServer(("127.0.0.1", 0), Quiet) as server:
        port = server.server_address[1]
        import threading
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            connection.request("GET", "/data")
            response = connection.getresponse()
            eq(response.status, 200)
            eq(json.loads(response.read()), {"ok": True, "值": "中"})
            connection.request("GET", "/missing")
            eq(connection.getresponse().status, 404)
            connection.close()
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/data", timeout=5) as answer:
                eq(json.loads(answer.read()), {"ok": True, "值": "中"})
                eq(answer.headers["Content-Type"], "application/json; charset=utf-8")
            raises(urllib.error.HTTPError, lambda: urllib.request.urlopen(f"http://127.0.0.1:{port}/missing", timeout=5))
        finally:
            server.shutdown()
            thread.join(timeout=5)


@check("URL、查询串、cookie")
def network_misc():
    parsed = urllib.parse.urlparse("https://example.com/a/b?x=1&y=%E4%B8%AD#frag")
    eq((parsed.scheme, parsed.netloc, parsed.path, parsed.fragment), ("https", "example.com", "/a/b", "frag"))
    eq(urllib.parse.parse_qs(parsed.query), {"x": ["1"], "y": ["中"]})
    eq(urllib.parse.quote("中 文"), "%E4%B8%AD%20%E6%96%87")
    eq(urllib.parse.unquote("%E4%B8%AD"), "中")
    eq(urllib.parse.urljoin("https://a/b/c", "../d"), "https://a/d")
    eq(urllib.parse.urlencode({"a": 1, "b": "中"}), "a=1&b=%E4%B8%AD")
    jar = http.cookies.SimpleCookie()
    jar["token"] = "abc"
    jar["token"]["path"] = "/"
    ok("token=abc" in jar.output(header="Set-Cookie:"))
    loaded = http.cookies.SimpleCookie()
    loaded.load("a=1; b=2")
    eq(loaded["b"].value, "2")
    eq(email.utils.formatdate(0, usegmt=True), "Thu, 01 Jan 1970 00:00:00 GMT")
    eq(email.utils.parsedate_to_datetime("Thu, 01 Jan 1970 00:00:00 GMT").year, 1970)


@check("TLS 和证书解析")
def network_tls():
    context = ssl.create_default_context()
    eq(context.verify_mode, ssl.CERT_REQUIRED)
    eq(context.check_hostname, True)
    ok(ssl.OPENSSL_VERSION.startswith("OpenSSL"))
    # 这张证书是自签的，只用来验「解析证书」这条路：不联网、不信任它。
    pem = b"""-----BEGIN CERTIFICATE-----
MIICyTCCAbGgAwIBAgIJAM/P6dUhtGyIMA0GCSqGSIb3DQEBCwUAMBQxEjAQBgNV
BAMMCTEyNy4wLjAuMTAeFw0yNjEyMTEwNTM5MzBaFw0zNjEyMDgwNTM5MzBaMBQx
EjAQBgNVBAMMCTEyNy4wLjAuMTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoC
ggEBAL64BzYFyfUWi6kk3oiVigNudSMLwsNqcXMhGu5lUstftbc67oiJPQ98Dxdq
tntP5ObE4gYfUH9axa91qZbCD2GTmca2FYyFN/LAqZzcglVilzS5NDrU7jfoFdQz
UctvgiJDkBG5HDYEI/AEdzpBR9m8v4aFJ5chDtyvEjHDh5BLG+AWo6iVXaSFXOBN
h6TlZydYNmvayIwtcpaQPokh8fK5y844cmUHoEWuzGOEsTzqX2+ir3Vd5gKT5lcm
n3LXPWca3UPTIFQZf+l0CHS0bnPFEUDublqaJ7ZvGt7NN0lzSvdQ89bZwcjruSgY
mlWbN0QaZ8FiUvadpvQYcQzl8vkCAwEAAaMeMBwwGgYDVR0RBBMwEYIJbG9jYWxo
b3N0hwR/AAABMA0GCSqGSIb3DQEBCwUAA4IBAQCWeGn3/S2AiNveiAtP4xsZEBQe
JSD8kx1BYBVOnUHQFSHpmb/+IPB2x1o1UnUjrrPVktFed7AzWsD9txS4xqaGFKCg
LeEl++luQXcwMBhvBynvhnB8PWkEkeBfEWX+y1Sb/jGIYW4x3/88fI/rXMVCe2ga
gliHdrqxobuoVBoN7rKZ25K89/9fw3iJNYFfLe6EVwFfAI3lYJA2mLdpcWagCbzq
Kwc9m+ogRpAB5HjyGgwe9j6hgi5hKxHvqu8pWDFnO3InmkgpMqU35Mb7wC8Ytfbn
yltFVUZlRZmkF0ghxDTguWI4J6lrZoBjZutx0tc2DcRi8S09UiOVlR+PdzV6
-----END CERTIFICATE-----"""
    decoded = ssl._ssl._test_decode_cert  # noqa: SLF001  只想确认解析器在
    info = None
    with tempfile.NamedTemporaryFile("wb", suffix=".pem", dir=WORK, delete=False) as handle:
        handle.write(pem)
        pem_path = handle.name
    try:
        info = decoded(pem_path)
    finally:
        os.remove(pem_path)
    eq(info["subject"], ((("commonName", "127.0.0.1"),),))
    ok("2036" in info["notAfter"], info["notAfter"])   # 格式随 OpenSSL 版本变（"Dec  8 05:39:30 2036 GMT"）
