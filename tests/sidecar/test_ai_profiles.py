"""Unit tests for src.sidecar.ai_profiles API key resolution."""

from unittest.mock import patch

from tests.test_helpers import setup_test_environment, import_module

setup_test_environment()

_profiles_mod = import_module("src.sidecar.ai_profiles")
resolve_profile_api_key = _profiles_mod.resolve_profile_api_key
build_profile_client = _profiles_mod.build_profile_client

_PLACEHOLDER = {"OLLAMA_API_KEY": "ollama-placeholder"}


def test_resolve_profile_api_key_profile_key_wins() -> None:
    """The profile's own key beats both the global and the Ollama key."""
    with patch.dict("os.environ", _PLACEHOLDER):
        assert resolve_profile_api_key("profile-key", "global-key") == "profile-key"


def test_resolve_profile_api_key_global_beats_ollama_placeholder() -> None:
    """A real global key is never replaced by the Ollama placeholder."""
    with patch.dict("os.environ", _PLACEHOLDER):
        assert resolve_profile_api_key("", "global-key") == "global-key"


def test_resolve_profile_api_key_ollama_is_last_resort() -> None:
    """With no real key, local Ollama setups still get their placeholder."""
    with patch.dict("os.environ", _PLACEHOLDER):
        assert resolve_profile_api_key("", "") == "ollama-placeholder"


def test_build_profile_client_uses_profile_env_key() -> None:
    """AI_CREATIVE_API_KEY reaches the creative profile's client."""
    env = {
        **_PLACEHOLDER,
        "AI_CREATIVE_BASE_URL": "http://test-host/v1",
        "AI_CREATIVE_MODEL": "test-creative-model",
        "AI_CREATIVE_API_KEY": "creative-key",
        "OPENAI_API_KEY": "global-key",
    }
    with patch.dict("os.environ", env):
        client = build_profile_client("creative")
    assert client is not None
    assert client.api_key == "creative-key"


def test_build_profile_client_falls_back_to_global_key() -> None:
    """Without a profile key, OPENAI_API_KEY is used, not the placeholder."""
    env = {
        **_PLACEHOLDER,
        "AI_FAST_BASE_URL": "http://test-host/v1",
        "AI_FAST_MODEL": "test-fast-model",
        "AI_FAST_API_KEY": "",
        "OPENAI_API_KEY": "global-key",
    }
    with patch.dict("os.environ", env):
        client = build_profile_client("fast")
    assert client is not None
    assert client.api_key == "global-key"


_FAST_PROFILE = {
    "AI_FAST_BASE_URL": "http://test-host/v1",
    "AI_FAST_MODEL": "test-fast-model",
    "ARC_AI_TIMEOUT": "1234",
}


def test_build_profile_client_long_running_uses_arc_timeout() -> None:
    """Queued jobs get ARC_AI_TIMEOUT, since local inference takes minutes."""
    with patch.dict("os.environ", _FAST_PROFILE):
        client = build_profile_client("fast")
    assert client is not None
    assert client.timeout == 1234.0


def test_build_profile_client_short_call_keeps_client_default() -> None:
    """A call a request waits on keeps AIClient's default, not the job timeout."""
    with patch.dict("os.environ", _FAST_PROFILE):
        client = build_profile_client("fast", long_running=False)
    assert client is not None
    assert client.timeout != 1234.0


def run_all_tests() -> None:
    """Run all AI profile tests."""
    test_resolve_profile_api_key_profile_key_wins()
    test_resolve_profile_api_key_global_beats_ollama_placeholder()
    test_resolve_profile_api_key_ollama_is_last_resort()
    test_build_profile_client_uses_profile_env_key()
    test_build_profile_client_falls_back_to_global_key()
    test_build_profile_client_long_running_uses_arc_timeout()
    test_build_profile_client_short_call_keeps_client_default()
    print("\n[PASS] All AI profile tests passed.")


if __name__ == "__main__":
    run_all_tests()
