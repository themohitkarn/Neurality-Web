import base64
import json
from datetime import datetime

from sqlalchemy import and_, or_


def _encode_cursor(value, row_id):
    if isinstance(value, datetime):
        value = value.isoformat()
    raw = json.dumps({"value": value, "id": row_id}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor, column):
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode()))
        value = payload["value"]
        python_type = column.type.python_type
        if python_type is datetime:
            value = datetime.fromisoformat(value)
        elif python_type is int:
            value = int(value)
        elif python_type is str:
            value = str(value)
        return value, payload["id"]
    except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid pagination cursor.") from exc


def cursor_page(query, model, *, sort_key="created_at", direction="desc", default_limit=20, max_limit=50, cursor_param="cursor", limit_param="limit"):
    """Apply stable keyset pagination; returns items, next cursor, and limit."""
    from flask import request

    column = getattr(model, sort_key)
    id_column = getattr(model, "id")
    try:
        limit = min(max(int(request.args.get(limit_param, default_limit)), 1), max_limit)
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid pagination limit.") from exc
    cursor = request.args.get(cursor_param)
    if cursor:
        value, row_id = _decode_cursor(cursor, column)
        if direction == "asc":
            query = query.filter(or_(column > value, and_(column == value, id_column > row_id)))
        else:
            query = query.filter(or_(column < value, and_(column == value, id_column < row_id)))

    ordering = column.asc() if direction == "asc" else column.desc()
    id_ordering = id_column.asc() if direction == "asc" else id_column.desc()
    rows = query.order_by(ordering, id_ordering).limit(limit + 1).all()
    has_more = len(rows) > limit
    rows = rows[:limit]
    next_cursor = _encode_cursor(getattr(rows[-1], sort_key), getattr(rows[-1], "id")) if has_more and rows else None
    return rows, next_cursor, limit
