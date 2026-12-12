"""Model allowlist tests for the agent settings."""

import unittest
from types import SimpleNamespace

from rig_agent.config import _models_env, resolve_model


class ModelListTests(unittest.TestCase):
    def test_default_model_is_always_allowed(self) -> None:
        models = _models_env("RIG_TEST_UNSET_MODELS", "beam-contributor")

        self.assertEqual(models, ("beam-contributor",))

    def test_requested_model_must_be_in_the_allowlist(self) -> None:
        settings = SimpleNamespace(
            model="beam-contributor", models=("beam-contributor", "hy4-flash")
        )

        self.assertEqual(resolve_model(settings, "hy4-flash"), "hy4-flash")
        self.assertEqual(resolve_model(settings, "unknown"), "beam-contributor")
        self.assertEqual(resolve_model(settings, None), "beam-contributor")

    def test_health_fallback_for_an_older_settings_shape(self) -> None:
        settings = SimpleNamespace(model="beam-contributor")

        self.assertEqual(resolve_model(settings, "hy4-flash"), "beam-contributor")


if __name__ == "__main__":
    unittest.main()
