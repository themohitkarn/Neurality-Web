"""
Locust Performance & Load Testing Suite for Neurality Backend APIs.
Execute via: locust -f tests/locustfile.py --headless -u 50 -r 10 -t 30s --host=http://localhost:5000
"""

from locust import HttpUser, task, between, EventHook

class NeuralityLoadTestUser(HttpUser):
    wait_time = between(1, 3)
    token = None

    def on_start(self):
        """Simulate user login and retrieve Bearer token."""
        response = self.client.post("/api/auth/login", json={
            "identifier": "alice@example.com",
            "password": "securepass123"
        })
        if response.status_code == 200:
            self.token = response.json().get("token")
        else:
            self.token = None

    @task(3)
    def fetch_home_feed(self):
        """Simulate frequent home feed fetching."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/posts/feed?page=1&per_page=10", headers=headers)

    @task(2)
    def fetch_stories_feed(self):
        """Simulate stories bar feed fetching."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/stories/feed", headers=headers)

    @task(2)
    def fetch_reels_feed(self):
        """Simulate vertical reels feed scrolling."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/reels/feed?page=1&per_page=8", headers=headers)

    @task(1)
    def check_notifications(self):
        """Simulate notification polling & unread count query."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        self.client.get("/api/notifications/unread-count", headers=headers)

    @task(1)
    def cache_health_check(self):
        """Simulate system cache health probe."""
        self.client.get("/api/system/cache-health")
