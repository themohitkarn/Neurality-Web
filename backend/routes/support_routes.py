import re

import requests
from flask import Blueprint, current_app, g, jsonify, request

from extensions import db, limiter
from models.social import SupportTicket
from utils.jwt_helper import token_required


support_bp = Blueprint("support", __name__)


@support_bp.post("/tickets")
@limiter.limit("5 per hour")
@token_required
def create_ticket():
    payload = request.get_json(silent=True) or {}
    subject = re.sub(r"\s+", " ", str(payload.get("subject") or "")).strip()
    message = str(payload.get("message") or "").strip()
    if not subject or len(subject) > 160 or len(message) < 10 or len(message) > 4000:
        return jsonify({"message": "Enter a subject and a message between 10 and 4000 characters."}), 400

    ticket = SupportTicket(user_id=g.current_user.id, subject=subject, message=message)
    db.session.add(ticket)
    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("support_ticket_create_failed user_id=%s", g.current_user.id)
        return jsonify({"message": "Unable to submit your support request."}), 503

    api_key = current_app.config.get("RESEND_API_KEY")
    recipient = current_app.config.get("SUPPORT_EMAIL", "support@neurality.in")
    sender = current_app.config.get("RESEND_FROM_EMAIL")
    notification_sent = False
    if api_key and sender and recipient:
        try:
            response = requests.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "from": sender,
                    "to": [recipient],
                    "subject": f"Support ticket #{ticket.id}: {subject}",
                    "text": f"Ticket #{ticket.id}\nUser ID: {g.current_user.id}\n\n{message}",
                },
                timeout=8,
            )
            notification_sent = 200 <= response.status_code < 300
            if not notification_sent:
                current_app.logger.warning("support_ticket_email_failed ticket_id=%s status=%s", ticket.id, response.status_code)
        except requests.RequestException:
            current_app.logger.exception("support_ticket_email_failed ticket_id=%s", ticket.id)
    else:
        current_app.logger.warning("support_ticket_email_not_configured ticket_id=%s", ticket.id)

    return jsonify({
        "message": "Your support request was submitted.",
        "ticket": {"id": ticket.id, "subject": ticket.subject, "status": ticket.status, "created_at": ticket.created_at.isoformat()},
        "notification_sent": notification_sent,
    }), 201


@support_bp.get("/tickets")
@limiter.limit("60 per minute")
@token_required
def list_my_tickets():
    tickets = (
        SupportTicket.query.filter_by(user_id=g.current_user.id)
        .order_by(SupportTicket.created_at.desc(), SupportTicket.id.desc())
        .limit(50)
        .all()
    )
    return jsonify({"tickets": [
        {"id": ticket.id, "subject": ticket.subject, "status": ticket.status, "created_at": ticket.created_at.isoformat()}
        for ticket in tickets
    ]})
