"""Keep module-level Flask app initialization isolated from any local .env database."""
import os

os.environ["DATABASE_URL"] = "sqlite:///:memory:"
os.environ["ENVIRONMENT"] = "testing"
os.environ["REDIS_URL"] = ""
