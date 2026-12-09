"""Helpers shared by every GPU worker. Copied into each image by workers/build.sh.

- safe(handler): expected problems (InputError: bad input) become short user-facing messages that
  start with "input: " (the gateway counts those per user); anything else, including a ValueError
  from deep inside a library, becomes "internal error (<class>)" and the traceback goes to the
  worker log only.
- text_of / int_of / seed_of: read one input field, raising InputError when it is unusable.
- fetch_public(url, max_bytes): download from a public https URL only (no private/loopback hosts).
- deliver(job, name, data, inline_key): upload a result to our gateway when the job carries upload
  details; small results may instead be returned inline as `<inline_key>_base64`.
"""
import base64
import http.client
import ipaddress
import random
import socket
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

INLINE_LIMIT = 6 * 1024 * 1024  # RunPod caps a job's output payload; bigger results must be uploaded
FETCH_DEADLINE_S = 20  # whole download, so a slow server cannot hold a GPU worker


class InputError(ValueError):
    """A problem with the job's input: its message is shown to the user."""


def safe(handle):
    def handler(job):
        try:
            return handle(job)
        except InputError as e:
            return {"error": f"input: {str(e)[:200]}"}
        except Exception as e:
            traceback.print_exc()
            # Only the class name leaves the worker (e.g. OutOfMemoryError); the message may hold paths.
            return {"error": f"internal error ({type(e).__name__})"}

    return handler


def text_of(inp, key, limit):
    v = str(inp.get(key) or "").strip()
    if not v:
        raise InputError(f"{key} is required")
    if len(v) > limit:
        raise InputError(f"{key} longer than {limit} characters")
    return v


def int_of(inp, key, default):
    v = inp.get(key)
    try:
        return int(default if v is None else v)
    except (TypeError, ValueError, OverflowError):
        raise InputError(f"{key} must be an integer")


def seed_of(inp):
    if inp.get("seed") is None:
        return random.randint(0, 2**31 - 1)
    seed = int_of(inp, "seed", 0)
    if not 0 <= seed <= 2**31 - 1:
        raise InputError("seed must be 0 to 2147483647")
    return seed


_NAT64 = ipaddress.ip_network("64:ff9b::/96")


def _public_ip(ip):
    try:
        ip = ipaddress.ip_address(ip)
    except ValueError:
        return False
    if ip.version == 6:  # an IPv4 address carried inside IPv6 is judged as that IPv4 address
        if ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        elif ip.sixtofour:
            ip = ip.sixtofour
        elif ip in _NAT64:
            ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
    # is_global also refuses shared/CGNAT space (100.64.0.0/10) and every reserved range
    return ip.is_global and not ip.is_multicast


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
        raise InputError("input URL resolves to a non-public address")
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
            raise InputError("input URL redirected to a non-public address")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# No proxy handler: a proxy would hide the real peer address from the check above.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect, _CheckedHTTPSHandler)


def fetch_public(url, max_bytes, what="input URL", deadline_s=FETCH_DEADLINE_S):
    try:
        u = urllib.parse.urlparse(str(url))
        host = u.hostname
    except ValueError:
        raise InputError(f"{what} is not a valid URL")
    if u.scheme != "https" or not host or not _public_host(host):
        raise InputError(f"{what} must be a public https URL")
    too_big = InputError(f"{what} larger than {max_bytes // (1024 * 1024)} MB")
    deadline = time.monotonic() + deadline_s
    late = InputError(f"{what} took longer than {deadline_s} s to download")
    # Hard stop: even a server that drips its headers byte by byte is cut off at the deadline.
    _tls.socks = []
    timer = threading.Timer(deadline_s, _cut, args=(_tls.socks,))
    timer.daemon = True
    timer.start()
    try:
        req = urllib.request.Request(str(url), headers={"user-agent": "gpu-worker/1"})
        with _opener.open(req, timeout=10) as r:
            declared = (r.headers.get("content-length") or "").strip()
            if declared.isdigit() and int(declared) > max_bytes:
                raise too_big
            chunks, size = [], 0
            while size <= max_bytes:
                if time.monotonic() > deadline:
                    raise late
                block = r.read1(min(256 * 1024, max_bytes + 1 - size))
                if not block:
                    break
                chunks.append(block)
                size += len(block)
            # A connection cut at the deadline ends the body early instead of raising: never pass
            # a truncated file on as if it were complete.
            if time.monotonic() > deadline:
                raise late
            if size <= max_bytes and r.length:
                raise InputError(f"could not download {what}: the connection closed early")
            data = b"".join(chunks)
    except urllib.error.HTTPError as e:
        raise InputError(f"could not download {what}: HTTP {e.code}")
    except InputError:
        raise
    except ValueError:  # http.client.InvalidURL and the like
        raise InputError(f"{what} is not a valid URL")
    except (urllib.error.URLError, socket.timeout, OSError, http.client.HTTPException):
        raise late if time.monotonic() > deadline else InputError(f"could not download {what}")
    finally:
        timer.cancel()
        _tls.socks = None
    if len(data) > max_bytes:
        raise too_big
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
