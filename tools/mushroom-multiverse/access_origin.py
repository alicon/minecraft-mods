"""Authorize the private Cloudflare origin using the app's Access assertion."""
from base64 import urlsafe_b64decode
from functools import lru_cache
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.request import urlopen

def decode(segment):
    return urlsafe_b64decode(segment + '=' * ((-len(segment)) % 4))

@lru_cache(maxsize=8)
def certificates(issuer, period):
    with urlopen(issuer+'/cdn-cgi/access/certs',timeout=8) as response:
        result = json.loads(response.read(128_000))
    return {item['kid']:item['cert'] for item in result['public_certs']}

def certificate_for(issuer, key):
    period = int(time.time()) // 3600
    return certificates(issuer,period).get(key)

@lru_cache(maxsize=32)
def verify_signature(certificate, signed, signature):
    public_key = subprocess.run(['/usr/bin/openssl','x509','-pubkey','-noout'],
                                input=certificate.encode(),capture_output=True,check=True,timeout=4).stdout
    with tempfile.TemporaryDirectory(prefix='multiverse-verify-') as path:
        keyfile, sigfile = Path(path)/'public.pem', Path(path)/'signature'
        keyfile.write_bytes(public_key)
        sigfile.write_bytes(signature)
        return subprocess.run(['/usr/bin/openssl','dgst','-sha256','-verify',keyfile,'-signature',sigfile],
                              input=signed,capture_output=True,timeout=4).returncode == 0

class Access:
    def __init__(self, hostname, team, audience, email, readonly_emails=()):
        if not re.fullmatch(r'[a-z0-9-]+',team) or not re.fullmatch(r'[a-f0-9]{64}',audience):
            raise ValueError('Invalid Cloudflare Access configuration')
        self.hostname = hostname
        self.issuer = 'https://'+team+'.cloudflareaccess.com'
        self.audience = audience
        self.email = email.strip().lower()
        self.readonly_emails = frozenset(
            item.strip().lower() for item in readonly_emails if item and item.strip()
        ) - {self.email}

    def authenticate(self, hostname, token):
        if hostname not in {self.hostname,self.hostname+':443'} or not token or len(token)>8192:
            return None
        try:
            header, payload, signature = token.split('.')
            if not all(re.fullmatch(r'[A-Za-z0-9_-]+',segment) for segment in (header,payload,signature)):
                return None
            settings = json.loads(decode(header))
            claims = json.loads(decode(payload))
            now = time.time()
            audience = claims['aud']
            email = claims['email'].lower() if isinstance(claims.get('email'), str) else ''
            role = 'owner' if email == self.email else ('viewer' if email in self.readonly_emails else None)
            if not (role and settings['alg']=='RS256' and claims['iss']==self.issuer and
                    isinstance(audience,list) and self.audience in audience and
                    claims['type']=='app' and float(claims['exp'])>now and float(claims.get('nbf',0))<=now):
                return None
            public = certificate_for(self.issuer,settings['kid'])
            return role if bool(public) and verify_signature(public,(header+'.'+payload).encode(),decode(signature)) else None
        except (AttributeError, OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
            return None

    def allows(self, hostname, token):
        return self.authenticate(hostname, token) is not None
