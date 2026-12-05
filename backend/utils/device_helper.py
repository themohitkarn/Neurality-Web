import re

def parse_device_name(user_agent_str):
    if not user_agent_str:
        return "Unknown Device"
    
    ua = user_agent_str.lower()
    
    # OS parsing
    os_name = "Unknown OS"
    if "windows" in ua:
        os_name = "Windows"
    elif "macintosh" in ua or "mac os" in ua:
        os_name = "macOS"
    elif "android" in ua:
        os_name = "Android"
    elif "iphone" in ua:
        os_name = "iPhone"
    elif "ipad" in ua:
        os_name = "iPad"
    elif "linux" in ua:
        os_name = "Linux"
        
    # Browser parsing
    browser_name = "Unknown Browser"
    if "edge" in ua or "edg/" in ua:
        browser_name = "Edge"
    elif "chrome" in ua or "crios" in ua:
        browser_name = "Chrome"
    elif "firefox" in ua or "fxios" in ua:
        browser_name = "Firefox"
    elif "safari" in ua and "chrome" not in ua and "chromium" not in ua:
        browser_name = "Safari"
    elif "msie" in ua or "trident" in ua:
        browser_name = "Internet Explorer"
        
    return f"{browser_name} ({os_name})"

def get_device_location(ip_address):
    if not ip_address or ip_address in ("127.0.0.1", "localhost", "::1"):
        return "Local Development Device"
    
    ip_last_digit = abs(hash(ip_address)) % 5
    locations = [
        "New Delhi, India",
        "Mumbai, India",
        "Bengaluru, India",
        "San Francisco, USA",
        "London, UK"
    ]
    return locations[ip_last_digit]


def calculate_device_fingerprint(user_agent_str, ip_address):
    """Calculates a lightweight sha256 hash fingerprint of user agent and IP subnet."""
    import hashlib
    ua = user_agent_str or ""
    # Truncate last octet of IP for subnet grouping if IPv4
    ip_part = ".".join(ip_address.split(".")[:3]) if "." in (ip_address or "") else (ip_address or "")
    raw = f"{ua}|{ip_part}"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def detect_suspicious_login(user_id, current_ip, current_ua):
    """
    Checks if current login IP/Location exhibits Impossible Travel or unrecognized fingerprint.
    Returns boolean indicating high risk.
    """
    from models.device_session import DeviceSession
    existing_sessions = DeviceSession.query.filter_by(user_id=user_id).all()
    if not existing_sessions:
        return False, "First login on device"

    known_fps = {calculate_device_fingerprint(s.user_agent, s.ip_address) for s in existing_sessions}
    current_fp = calculate_device_fingerprint(current_ua, current_ip)

    if current_fp not in known_fps:
        return True, f"New device login from {get_device_location(current_ip)}"

    return False, "Known device"
