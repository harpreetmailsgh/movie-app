# Stand-in for Expo's push API during the server test: records every
# request body and answers like Expo does for accepted messages.
import json, http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        with open("/out/pushes.jsonl", "a") as f:
            f.write(body.decode() + "\n")
        msgs = json.loads(body)
        out = json.dumps({"data": [{"status": "ok", "id": str(i)} for i, _ in enumerate(msgs)]}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(out)
http.server.HTTPServer(("0.0.0.0", 9999), H).serve_forever()
