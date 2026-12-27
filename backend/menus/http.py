import socket
import urllib.request

LOCAL_PROXY = "http://127.0.0.1:7890"


def _proxy_up():
    sock = socket.socket()
    sock.settimeout(0.3)
    try:
        sock.connect(("127.0.0.1", 7890))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def urlopen(url, timeout=None, direct=False, proxy=None):
    # urllib.request.urlopen keeps one process-wide opener. ProxyHandler snapshots
    # system/env proxies when that opener is built, so a long-running Django
    # process can keep sending traffic to a proxy that has already been turned off.
    if proxy:
        handler = urllib.request.ProxyHandler({"http": proxy, "https": proxy})
    elif direct:
        handler = urllib.request.ProxyHandler({})
    else:
        handler = urllib.request.ProxyHandler()
    opener = urllib.request.build_opener(handler)
    return opener.open(url, timeout=timeout)


def openai_urlopen(url, timeout=None):
    if _proxy_up():
        return urlopen(url, timeout=timeout, proxy=LOCAL_PROXY)
    return urlopen(url, timeout=timeout, direct=True)
