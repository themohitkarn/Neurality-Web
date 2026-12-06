"""
Locust Performance & Load Testing Suite for Neurality Backend APIs.
Execute via: locust -f tests/locustfile.py --headless -u 50 -r 10 -t 30s --host=http://localhost:5000
"""

import os
from locust import HttpUser, task, between

class NeuralityLoadTestUser(HttpUser):
    wait_time = between(1, 3)
    token = None

    def on_start(self):
        """Simulate user login and retrieve Bearer token."""
        identifier = os.getenv("LOAD_TEST_IDENTIFIER")
        password = os.getenv("LOAD_TEST_PASSWORD")
        if not identifier or not password:
            self.token = None
            return
        response = self.client.post("/api/auth/login", json={"identifier": identifier, "password": password})
        if response.status_code == 200:
            self.token = response.json().get("token")
        else:
            self.token = None

    @task(3)
    def fetch_home_feed(self):
        """Simulate frequent home feed fetching."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/posts/feed?limit=10", headers=headers)

    @task(2)
    def fetch_stories_feed(self):
        """Simulate stories bar feed fetching."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/stories/feed", headers=headers)

    @task(2)
    def fetch_reels_feed(self):
        """Simulate vertical reels feed scrolling."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/reels/feed?limit=8", headers=headers)

    @task(1)
    def check_notifications(self):
        """Simulate notification polling & unread count query."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/notifications/unread-count", headers=headers)

    @task(1)
    def cache_health_check(self):
        """Simulate system cache health probe."""
        self.client.get("/api/system/cache-health")
