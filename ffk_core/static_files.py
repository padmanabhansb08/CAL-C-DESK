"""The pages and scripts the desk serves, with every script and style they name stamped by its content.

A link such as app.js?v=49 is sent as app.js?v=<fingerprint>, so it changes exactly when the file does."""
import hashlib
import re
from pathlib import Path

LINK = re.compile(rb"""(?<=["'])([\w./-]+\.(?:js|css))\?v=\w+(?=["'])""")
_loaded = {}


def load(path):
    """(content to send, its fingerprint) for one file under public/."""
    path = Path(path)
    info = path.stat()
    stamp = (info.st_mtime_ns, info.st_size)
    links = path.suffix == '.html' or path.name == 'app.js'  # the files that name other scripts and styles
    saved = _loaded.get(path)
    if saved and saved[0] == stamp and not links:
        return saved[1:]
    content = path.read_bytes()
    if links:
        def stamped(match):
            target = path.parent / match[1].decode()
            return match[1] + b'?v=' + load(target)[1].encode() if target.is_file() else match[0]
        content = LINK.sub(stamped, content)
    tag = hashlib.sha256(content).hexdigest()[:12]
    _loaded[path] = (stamp, content, tag)
    return content, tag
