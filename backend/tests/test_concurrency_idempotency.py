from concurrent.futures import ThreadPoolExecutor
import tempfile
import unittest
from pathlib import Path

from app import create_app
from config import Config
from extensions import db
from models.post import Post
from models.reel import Reel
from models.social import PinnedPost, SavedPost
from models.story import Story, StoryReaction, StorySeen
from models.user import User
from utils.jwt_helper import generate_token


class ConcurrencyTestConfig(Config):
    TESTING = True
    SQLALCHEMY_ENGINE_OPTIONS = {"connect_args": {"check_same_thread": False, "timeout": 30}}


class ConcurrencyIdempotencyTestCase(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        db_file = Path(self.tempdir.name) / "concurrency.db"

        class LocalConfig(ConcurrencyTestConfig):
            SQLALCHEMY_DATABASE_URI = f"sqlite:///{db_file.as_posix()}"

        self.app = create_app(LocalConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        db.create_all()

        self.alice = User(username="con_alice", email="con_alice@example.com", password_hash="x")
        self.bob = User(username="con_bob", email="con_bob@example.com", password_hash="x")
        self.priv = User(username="con_priv", email="con_priv@example.com", password_hash="x", is_private=True)
        db.session.add_all([self.alice, self.bob, self.priv])
        db.session.flush()

        self.posts = [
            Post(user_id=self.alice.id, image_path=f"posts/p{i}.jpg", caption=f"post {i}")
            for i in range(4)
        ]
        db.session.add_all(self.posts)
        self.reel = Reel(
            user_id=self.alice.id,
            video_path="reels/test.mp4",
            thumbnail_path="thumbnails/test.jpg",
            caption="concurrent reel",
        )
        self.story = Story(user_id=self.alice.id, image_path="stories/s.jpg")
        db.session.add_all([self.reel, self.story])
        db.session.commit()

        self.alice_id = self.alice.id
        self.bob_id = self.bob.id
        self.priv_id = self.priv.id
        self.post_ids = [p.id for p in self.posts]
        self.reel_id = self.reel.id
        self.story_id = self.story.id

        self.token_bob = generate_token(self.bob_id)
        self.token_alice = generate_token(self.alice_id)
        db.session.remove()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        db.engine.dispose()
        self.app_context.pop()
        self.tempdir.cleanup()

    def _fire_parallel(self, workers, fn):
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(fn, idx) for idx in range(workers)]
            return [f.result() for f in futures]

    def _post_with_new_client(self, path, token, json_body=None):
        with self.app.test_client() as client:
            return client.post(
                path,
                json=json_body,
                headers={"Authorization": f"Bearer {token}"},
            ).status_code

    def test_concurrent_save_post_and_reel_idempotent(self):
        post_id = self.post_ids[0]
        statuses = self._fire_parallel(
            8, lambda _: self._post_with_new_client(f"/api/social/posts/{post_id}/save", self.token_bob)
        )
        self.assertTrue(all(code in (200, 201) for code in statuses), statuses)
        db.session.remove()
        self.assertLessEqual(SavedPost.query.filter_by(user_id=self.bob_id, post_id=post_id).count(), 1)

        reel_id = self.reel_id
        reel_statuses = self._fire_parallel(
            8, lambda _: self._post_with_new_client(f"/api/reels/save/{reel_id}", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in reel_statuses), reel_statuses)
        db.session.remove()
        self.assertLessEqual(SavedPost.query.filter_by(user_id=self.bob_id, reel_id=reel_id).count(), 1)

    def test_concurrent_post_and_reel_like_repost_never_500(self):
        post_id = self.post_ids[0]
        like_statuses = self._fire_parallel(
            5, lambda _: self._post_with_new_client(f"/api/posts/like/{post_id}", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in like_statuses), like_statuses)

        repost_statuses = self._fire_parallel(
            8, lambda _: self._post_with_new_client(f"/api/posts/repost/{post_id}", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in repost_statuses), repost_statuses)

        reel_id = self.reel_id
        reel_like_statuses = self._fire_parallel(
            5, lambda _: self._post_with_new_client(f"/api/reels/like/{reel_id}", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in reel_like_statuses), reel_like_statuses)

        reel_repost_statuses = self._fire_parallel(
            8, lambda _: self._post_with_new_client(f"/api/reels/repost/{reel_id}", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in reel_repost_statuses), reel_repost_statuses)

    def test_concurrent_follow_and_request_never_500(self):
        alice_id = self.alice_id
        priv_id = self.priv_id

        follow_statuses = self._fire_parallel(
            5, lambda _: self._post_with_new_client(f"/api/follow/{alice_id}", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in follow_statuses), follow_statuses)

        req_statuses = self._fire_parallel(
            6,
            lambda _: self._post_with_new_client(
                "/api/follow/request", self.token_bob, json_body={"receiver_id": priv_id}
            ),
        )
        self.assertTrue(all(code in (200, 201) for code in req_statuses), req_statuses)

    def test_concurrent_pin_respects_limit_of_three(self):
        # Pre-pin 2 posts, then race pinning posts 3 and 4 simultaneously.
        self._post_with_new_client(f"/api/social/posts/{self.post_ids[0]}/pin", self.token_alice)
        self._post_with_new_client(f"/api/social/posts/{self.post_ids[1]}/pin", self.token_alice)

        target_ids = [self.post_ids[2], self.post_ids[3]]
        statuses = self._fire_parallel(
            6,
            lambda i: self._post_with_new_client(
                f"/api/social/posts/{target_ids[i % 2]}/pin", self.token_alice
            ),
        )
        self.assertTrue(all(code in (200, 400) for code in statuses), statuses)
        db.session.remove()
        self.assertLessEqual(PinnedPost.query.filter_by(user_id=self.alice_id).count(), 3)

    def test_concurrent_story_reaction_and_seen_single_row(self):
        story_id = self.story_id
        react_statuses = self._fire_parallel(
            8,
            lambda _: self._post_with_new_client(
                f"/api/stories/{story_id}/react", self.token_bob, json_body={"emoji": "🔥"}
            ),
        )
        self.assertTrue(all(code == 200 for code in react_statuses), react_statuses)
        db.session.remove()
        self.assertEqual(StoryReaction.query.filter_by(user_id=self.bob_id, story_id=story_id).count(), 1)

        seen_statuses = self._fire_parallel(
            8, lambda _: self._post_with_new_client(f"/api/stories/{story_id}/seen", self.token_bob)
        )
        self.assertTrue(all(code == 200 for code in seen_statuses), seen_statuses)
        db.session.remove()
        self.assertEqual(StorySeen.query.filter_by(user_id=self.bob_id, story_id=story_id).count(), 1)


if __name__ == "__main__":
    unittest.main()
