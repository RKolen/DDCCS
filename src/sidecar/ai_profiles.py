"""Model-profile AI clients, shared by `app` and the sidecar route modules."""

import os
from typing import Any, Dict, Optional

from src.ai.ai_client import AIClient
from src.config.config_loader import get_profile_api_key, load_config


def resolve_profile_api_key(profile_key: str, global_key: str) -> str:
    """Pick the API key for a profile call.

    Real keys come first. OLLAMA_API_KEY is only a placeholder that local
    Ollama ignores, so it is the last resort: sent to a hosted provider it
    would replace a real key and every call would fail with 401.

    Args:
        profile_key: The profile's own key (AI_CREATIVE_API_KEY / AI_FAST_API_KEY).
        global_key: The global key (OPENAI_API_KEY).

    Returns:
        The first non-empty key, or an empty string.
    """
    return profile_key or global_key or os.getenv("OLLAMA_API_KEY", "")


def build_profile_client(
    profile_name: str,
    long_running: bool = True,
) -> Optional[AIClient]:
    """Build an AIClient for a named model profile, or None if unconfigured.

    A profile with no base URL or model yields None rather than a client, so
    a caller never falls through to the OpenAI SDK's default hosted endpoint.

    Args:
        profile_name: The model registry profile to use ("fast" / "creative").
        long_running: True for queued jobs, which get ARC_AI_TIMEOUT. False for
            calls a request is waiting on, which keep AIClient's own default.

    Returns:
        A configured AIClient, or None when no usable profile is available.
    """
    config = load_config()
    profile = (
        config.model_registry.get_profile(profile_name)
        or config.model_registry.get_active_profile()
    )
    if profile is None or not profile.base_url or not profile.model:
        return None
    client_config: Dict[str, Any] = {
        "api_key": resolve_profile_api_key(
            get_profile_api_key(profile.name), config.ai.api_key
        ),
        "base_url": profile.base_url,
        "model": profile.model,
        "default_temperature": profile.temperature,
        "default_max_tokens": max(profile.max_tokens, 2000),
    }
    if long_running:
        # Local inference takes minutes per call; the default 30s timeout would
        # abort every arc call. ARC_AI_TIMEOUT tunes it.
        client_config["timeout"] = float(os.getenv("ARC_AI_TIMEOUT", "1800"))
    return AIClient(**client_config)
