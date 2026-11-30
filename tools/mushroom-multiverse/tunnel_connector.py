"""Keep the remotely managed Cloudflare Tunnel token in the login keychain."""
import argparse
import base64
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
from urllib.parse import parse_qs
import uuid

ACCOUNT = 'mushroom-multiverse-mac'
SERVICE = 'com.alicon.mushroom-multiverse-tunnel'
SECURITY = '/usr/bin/security'
CLOUDFLARED = Path.home()/'.local/bin/cloudflared'

def credential():
    result = subprocess.run([SECURITY,'find-generic-password','-a',ACCOUNT,'-s',SERVICE,'-w'],
                            text=True,capture_output=True,timeout=10)
    return result.stdout.strip() if result.returncode == 0 else ''

def set_credential(value):
    if credential():
        return hmac.compare_digest(credential(),value)
    command = f'add-generic-password -a {ACCOUNT} -s {SERVICE} -w {value}\n'
    subprocess.run([SECURITY,'-i'],input=command,text=True,capture_output=True,timeout=15)
    return hmac.compare_digest(credential(),value)

class Setup(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def reply(self, code, content):
        data = content.encode()
        self.send_response(code)
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        if self.path != self.server.path or self.headers.get('Host') != '127.0.0.1:8766':
            return self.reply(404,'Setup unavailable.')
        self.reply(200,'<!doctype html><html><title>Mac tunnel setup</title>'
            '<h1>Mac tunnel setup</h1><form method="post" autocomplete="off">'
            '<label>Cloudflare connector command <input type="password" name="command" autocomplete="off" required></label>'
            '<button type="submit">Store in Mac Keychain</button></form>')
    def do_POST(self):
        if (self.path != self.server.path or self.headers.get('Host') != '127.0.0.1:8766'
                or self.headers.get('Sec-Fetch-Site') != 'same-origin'
                or self.headers.get('Origin') not in {'http://127.0.0.1:8766','null'}):
            return self.reply(404,'Setup unavailable.')
        try:
            length = int(self.headers.get('Content-Length','0'))
            if not 0 < length <= 16000:
                raise ValueError
            candidate = parse_qs(self.rfile.read(length).decode())['command'][0].strip()
            tokens = re.findall(r'(?<![\w-])eyJ[A-Za-z0-9_\-+/=]{80,}(?![\w-])', candidate)
            if len(tokens)!=1:
                raise ValueError
            token = tokens[0]
            decoded = json.loads(base64.urlsafe_b64decode(token+'='*((-len(token))%4)))
            if uuid.UUID(decoded['t']) != self.server.tunnel_id or not decoded.get('s') or not decoded.get('a'):
                raise ValueError
            if not set_credential(token):
                return self.reply(409,'Could not store the connector in Mac Keychain.')
        except (ValueError,TypeError,KeyError,subprocess.SubprocessError):
            return self.reply(400,'The copied text does not contain this tunnel’s connector token.')
        self.server.saved = True
        self.reply(200,'<!doctype html><title>Connector stored</title><h1>Connector stored in Mac Keychain</h1>')

def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--receive', type=uuid.UUID)
    args = parser.parse_args()
    if args.receive:
        with HTTPServer(('127.0.0.1',8766),Setup) as server:
            server.timeout = 2
            server.saved = False
            server.tunnel_id = args.receive
            server.path = '/'+secrets.token_urlsafe(20)
            print('http://127.0.0.1:8766'+server.path,flush=True)
            expires = time.monotonic()+600
            while not server.saved and time.monotonic()<expires:
                server.handle_request()
            raise SystemExit(0 if server.saved else 1)
    value = credential()
    if not value:
        raise SystemExit('Cloudflare connector credential is unavailable in Mac Keychain.')
    env = os.environ.copy()
    env['TUNNEL_TOKEN'] = value
    os.execve(CLOUDFLARED,[str(CLOUDFLARED),'tunnel','--no-autoupdate','run'],env)

if __name__ == '__main__':
    main()
