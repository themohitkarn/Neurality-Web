import unittest

from sqlalchemy.engine import make_url

from config import normalize_database_url


class DatabaseUrlTests(unittest.TestCase):
    def test_postgres_urls_select_psycopg3_driver(self):
        for original in (
            "postgres://user:password@db.example.test/neurality",
            "postgresql://user:password@db.example.test/neurality",
        ):
            parsed = make_url(normalize_database_url(original))
            self.assertEqual(parsed.drivername, "postgresql+psycopg")
            self.assertEqual(parsed.host, "db.example.test")
