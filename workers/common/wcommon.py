"""Helpers shared by every GPU worker. Copied into each image by workers/build.sh.

- safe(handler): expected problems (ValueError: bad input) become short user-facing messages that
  start with "input: " (the gateway counts those per user); anything else becomes
  "internal error (<class>)" and the traceback goes to the worker log only.
- fetch_public(url, max_bytes): download from a public https URL only (no private/loopback hosts).
- deliver(job, name, data, inline_key): upload a result to our gateway when the job carries upload
  details; small results may instead be returned inline as `<inline_key>_base64`.
"""
import base64
import http.client
import ipaddress
import socket
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

INLINE_LIMIT = 6 * 1024 * 1024  # RunPod caps a job's output payload; bigger results must be uploaded
FETCH_DEADLINE_S = 20  # whole download, so a slow server cannot hold a GPU worker


def safe(handle):
    def handler(job):
        try:
            return handle(job)
        except ValueError as e:
            return {"error": f"input: {str(e)[:200]}"}
        except Exception as e:
            traceback.print_exc()
            # Only the class name leaves the worker (e.g. OutOfMemoryError); the message may hold paths.
            return {"error": f"internal error ({type(e).__name__})"}

    return handler


def _public_ip(ip):
    ip = ipaddress.ip_address(ip)
    if getattr(ip, "ipv4_mapped", None):
        ip = ip.ipv4_mapped
    return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified)


def _public_host(host):
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False
    return bool(infos) and all(_public_ip(info[4][0].split("%")[0]) for info in infos)


_tls = threading.local()  # sockets opened by the current fetch, so its deadline can cut them


def _checked_create_connection(*args, **kwargs):
    sock = socket.create_connection(*args, **kwargs)
    peer = sock.getpeername()[0].split("%")[0]
    if not _public_ip(peer):
        sock.close()
        raise ValueError("input URL resolves to a non-public address")
    socks = getattr(_tls, "socks", None)
    if socks is not None:
        socks.append(sock)
    return sock


def _cut(socks):
    for s in socks:
        try:
            s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


class _CheckedHTTPSConnection(http.client.HTTPSConnection):
    """Checks the address actually connected to, before TLS or any byte is sent, so DNS cannot
    point the download at a private address after the name was checked (DNS rebinding)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = _checked_create_connection


class _CheckedHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_CheckedHTTPSConnection, req, context=self._context)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Follow redirects only to other public https URLs."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        u = urllib.parse.urlparse(newurl)
        if u.scheme != "https" or not u.hostname or not _public_host(u.hostname):
            raise ValueError("input URL redirected to a non-public address")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# No proxy handler: a proxy would hide the real peer address from the check above.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect, _CheckedHTTPSHandler)


def fetch_public(url, max_bytes, what="input URL"):
    u = urllib.parse.urlparse(str(url))
    if u.scheme != "https" or not u.hostname or not _public_host(u.hostname):
        raise ValueError(f"{what} must be a public https URL")
    deadline = time.monotonic() + FETCH_DEADLINE_S
    late = ValueError(f"{what} took longer than {FETCH_DEADLINE_S} s to download")
    # Hard stop: even a server that drips its headers byte by byte is cut off at the deadline.
    _tls.socks = []
    timer = threading.Timer(FETCH_DEADLINE_S, _cut, args=(_tls.socks,))
    timer.daemon = True
    timer.start()
    try:
        req = urllib.request.Request(str(url), headers={"user-agent": "gpu-worker/1"})
        with _opener.open(req, timeout=10) as r:
            chunks, size = [], 0
            while size <= max_bytes:
                if time.monotonic() > deadline:
                    raise late
                block = r.read1(min(256 * 1024, max_bytes + 1 - size))
                if not block:
                    break
                chunks.append(block)
                size += len(block)
            data = b"".join(chunks)
    except urllib.error.HTTPError as e:
        raise ValueError(f"could not download {what}: HTTP {e.code}")
    except ValueError:
        raise
    except (urllib.error.URLError, socket.timeout, OSError, http.client.HTTPException):
        raise late if time.monotonic() > deadline else ValueError(f"could not download {what}")
    finally:
        timer.cancel()
        _tls.socks = None
    if len(data) > max_bytes:
        raise ValueError(f"{what} larger than {max_bytes // (1024 * 1024)} MB")
    return data


def deliver(job, name, data, inline_key):
    """Upload `data` as `name` to the gateway; fall back to inline base64 when it is small enough."""
    up = ((job.get("input") or {}).get("_job") or {}).get("upload")
    if up and up.get("url") and up.get("token"):
        req = urllib.request.Request(
            f"{up['url']}/{name}",
            data=data,
            method="PUT",
            headers={"x-upload-token": up["token"], "content-type": "application/octet-stream"},
        )
        last = None
        for _ in range(3):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    if r.status == 201:
                        return {}
            except Exception as e:  # retried below, then reported
                last = e
        print(f"upload of {name} failed: {last}")
    if len(data) <= INLINE_LIMIT:
        return {f"{inline_key}_base64": base64.b64encode(data).decode()}
    raise RuntimeError(f"could not deliver {name} ({len(data)} bytes)")
