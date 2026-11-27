"""
Configuration Loader

Loads configuration from multiple sources with precedence:
1. CLI arguments (highest)
2. Environment variables
3. config.json file
4. Default values (lowest)
"""

import json
import os
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from src.config.config_types import (
    AIConfig,
    ComfyUIAssets,
    ComfyUILocal,
    DisplayConfig,
    DnDConfig,
    DrupalConfig,
    MilvusConfig,
    MilvusEmbeddingConfig,
    ModelProfile,
    ModelRegistryConfig,
    PathConfig,
    RAGConfig,
    RulesetConfig,
    SidecarConfig,
)
from src.utils.errors import display_error, FileSystemError


# Default config file location
DEFAULT_CONFIG_FILE = Path("game_data/config.json")


def load_config(
    config_path: Optional[Path] = None,
    env_prefix: str = "",
) -> DnDConfig:
    """Load configuration from all sources.

    Precedence (highest to lowest):
    1. Environment variables
    2. config.json file
    3. Default values

    Args:
        config_path: Optional path to config file
        env_prefix: Optional prefix for environment variables

    Returns:
        DnDConfig with merged settings
    """
    # Start with defaults
    config = DnDConfig()

    # Load from config file
    file_config = _load_config_file(config_path or DEFAULT_CONFIG_FILE)
    if file_config:
        config = _merge_config(config, file_config)

    # Override with environment variables
    config = _apply_env_overrides(config, env_prefix)

    # Store config file path
    config.config_file_path = config_path or DEFAULT_CONFIG_FILE

    return config


def _load_config_file(config_path: Path) -> Optional[Dict[str, Any]]:
    """Load configuration from JSON file.

    Args:
        config_path: Path to config file

    Returns:
        Configuration dict or None if file doesn't exist
    """
    if not config_path.exists():
        return None

    try:
        with open(config_path, "r", encoding="utf-8") as file:
            return json.load(file)
    except (OSError, json.JSONDecodeError) as error:
        print(f"[WARNING] Could not load config file: {error}")
        return None


def _merge_config(base: DnDConfig, override: Dict[str, Any]) -> DnDConfig:
    """Merge override dict into base config.

    Args:
        base: Base DnDConfig
        override: Override values from file

    Returns:
        New DnDConfig with merged values
    """
    # AI config
    if "ai" in override:
        ai_data = override["ai"]
        base.ai = AIConfig(
            api_key=ai_data.get("api_key", base.ai.api_key),
            base_url=ai_data.get("base_url", base.ai.base_url),
            model=ai_data.get("model", base.ai.model),
            temperature=ai_data.get("temperature", base.ai.temperature),
            max_tokens=ai_data.get("max_tokens", base.ai.max_tokens),
            enabled=ai_data.get("enabled", base.ai.enabled),
            character_overrides=ai_data.get("character_overrides", {}),
        )

    # RAG config
    if "rag" in override:
        rag_data = override["rag"]
        base.rag = RAGConfig(
            enabled=rag_data.get("enabled", base.rag.enabled),
            wiki_base_url=rag_data.get("wiki_base_url", base.rag.wiki_base_url),
            rules_base_url=rag_data.get("rules_base_url", base.rag.rules_base_url),
            cache_ttl=rag_data.get("cache_ttl", base.rag.cache_ttl),
            max_cache_size=rag_data.get("max_cache_size", base.rag.max_cache_size),
            search_depth=rag_data.get("search_depth", base.rag.search_depth),
            min_relevance=rag_data.get("min_relevance", base.rag.min_relevance),
        )

    # Ruleset config
    if "ruleset" in override:
        base.ruleset = RulesetConfig(
            sourcebooks=override["ruleset"].get("sourcebooks", base.ruleset.sourcebooks),
        )

    # Display config
    if "display" in override:
        display_data = override["display"]
        base.display = DisplayConfig(
            use_rich=display_data.get("use_rich", base.display.use_rich),
            theme=display_data.get("theme", base.display.theme),
            max_line_width=display_data.get("max_line_width", base.display.max_line_width),
            enable_tts=display_data.get("enable_tts", base.display.enable_tts),
            tts_voice=display_data.get("tts_voice", base.display.tts_voice),
            tts_speed=display_data.get("tts_speed", base.display.tts_speed),
        )

    # Path config
    if "paths" in override:
        paths_data = override["paths"]
        base.paths = PathConfig(
            game_data_dir=Path(paths_data.get("game_data_dir", base.paths.game_data_dir)),
            cache_dir=Path(paths_data.get("cache_dir", base.paths.cache_dir)),
        )

    # Milvus config
    if "milvus" in override:
        milvus_data = override["milvus"]
        base.milvus = MilvusConfig(
            enabled=milvus_data.get("enabled", base.milvus.enabled),
            host=milvus_data.get("host", base.milvus.host),
            port=milvus_data.get("port", base.milvus.port),
            collection_prefix=milvus_data.get(
                "collection_prefix", base.milvus.collection_prefix
            ),
            embedding=MilvusEmbeddingConfig(
                model=milvus_data.get(
                    "embedding_model", base.milvus.embedding.model
                ),
                dim=milvus_data.get("embedding_dim", base.milvus.embedding.dim),
            ),
            top_k=milvus_data.get("top_k", base.milvus.top_k),
            similarity_threshold=milvus_data.get(
                "similarity_threshold", base.milvus.similarity_threshold
            ),
        )

    # Drupal integration config
    if "drupal" in override:
        drupal_data = override["drupal"]
        base.drupal = DrupalConfig(
            base_url=drupal_data.get("base_url", base.drupal.base_url),
            user=drupal_data.get("user", base.drupal.user),
            password=drupal_data.get("password", base.drupal.password),
            gatsby_webhook_url=drupal_data.get(
                "gatsby_webhook_url", base.drupal.gatsby_webhook_url
            ),
        )

    # Model registry config
    if "model_registry" in override:
        base.model_registry = _parse_model_registry(override["model_registry"])

    # Sidecar config
    if "sidecar" in override:
        sc = override["sidecar"]
        base.sidecar = SidecarConfig(
            host=sc.get("host", base.sidecar.host),
            port=sc.get("port", base.sidecar.port),
            timeout=sc.get("timeout", base.sidecar.timeout),
            min_confidence=sc.get("min_confidence", base.sidecar.min_confidence),
            log_level=sc.get("log_level", base.sidecar.log_level),
            secret=sc.get("secret", base.sidecar.secret),
            reload=sc.get("reload", base.sidecar.reload),
        )

    return base


def _parse_model_registry(data: Dict[str, Any]) -> ModelRegistryConfig:
    """Parse a model_registry dict into a ModelRegistryConfig.

    Args:
        data: Raw dict from config file.

    Returns:
        Populated ModelRegistryConfig.
    """
    profiles: Dict[str, ModelProfile] = {}
    for name, profile_data in data.get("profiles", {}).items():
        profiles[name] = ModelProfile(
            name=name,
            provider=profile_data.get("provider", "openai"),
            base_url=profile_data.get("base_url", ""),
            model=profile_data.get("model", ""),
            temperature=float(profile_data.get("temperature", 0.7)),
            max_tokens=int(profile_data.get("max_tokens", 1000)),
            description=profile_data.get("description", ""),
        )
    return ModelRegistryConfig(
        active_profile=data.get("active_profile", "default"),
        profiles=profiles,
    )


def _apply_env_model_profiles(
    config: DnDConfig,
    get_env: Callable[..., Any],
    get_env_float: Callable[..., Any],
    get_env_int: Callable[..., Any],
) -> None:
    """Apply model registry profile overrides from environment variables.

    Args:
        config: DnDConfig to update in-place.
        get_env: Callable to read a string env var.
        get_env_float: Callable to read a float env var with default.
        get_env_int: Callable to read an int env var with default.
    """
    creative_model = get_env("AI_CREATIVE_MODEL")
    creative_base_url = get_env("AI_CREATIVE_BASE_URL")
    if creative_model or creative_base_url:
        config.model_registry.profiles["creative"] = ModelProfile(
            name="creative",
            provider="openai",
            base_url=creative_base_url or "",
            model=creative_model or "",
            temperature=get_env_float("AI_CREATIVE_TEMPERATURE", 0.9),
            max_tokens=get_env_int("AI_CREATIVE_MAX_TOKENS", 2000),
            description="Creative model for story writing and combat narration",
        )

    fast_model = get_env("AI_FAST_MODEL")
    fast_base_url = get_env("AI_FAST_BASE_URL")
    if fast_model or fast_base_url:
        config.model_registry.profiles["fast"] = ModelProfile(
            name="fast",
            provider="openai",
            base_url=fast_base_url or "",
            model=fast_model or "",
            temperature=get_env_float("AI_FAST_TEMPERATURE", 0.3),
            max_tokens=get_env_int("AI_FAST_MAX_TOKENS", 500),
            description="Fast model for analysis and evaluation tasks",
        )


def get_profile_api_key(profile_name: str) -> str:
    """Return a model profile's own API key from AI_<PROFILE>_API_KEY.

    Read from the environment on demand so a key never lands in config.json.

    Args:
        profile_name: Profile name, e.g. "creative" or "fast".

    Returns:
        The key, or an empty string when the profile has none.
    """
    if not profile_name:
        return ""
    return os.getenv(f"AI_{profile_name.upper()}_API_KEY", "")


def _apply_env_drupal_overrides(config: DnDConfig, get_env: Any) -> None:
    """Apply Drupal integration overrides from environment variables.

    Args:
        config: DnDConfig to update in-place.
        get_env: Callable to read a string env var.
    """
    drupal_base_url = get_env("DRUPAL_BASE_URL")
    if drupal_base_url:
        config.drupal.base_url = drupal_base_url

    drupal_user = get_env("DRUPAL_USER")
    if drupal_user:
        config.drupal.user = drupal_user

    drupal_password = get_env("DRUPAL_PASSWORD")
    if drupal_password:
        config.drupal.password = drupal_password

    gatsby_webhook_url = get_env("DRUPAL_GATSBY_WEBHOOK_URL")
    if gatsby_webhook_url:
        config.drupal.gatsby_webhook_url = gatsby_webhook_url

    graphql_token = get_env("DRUPAL_GRAPHQL_TOKEN")
    if graphql_token:
        config.drupal.graphql_token = graphql_token

    ca_bundle = get_env("MKCERT_CA")
    if ca_bundle:
        config.drupal.ca_bundle = ca_bundle


def _apply_env_milvus_overrides(
    config: DnDConfig,
    get_env: Any,
    get_env_bool: Any,
    get_env_int: Any,
    get_env_float: Any,
) -> None:
    """Apply Milvus configuration overrides from environment variables.

    Args:
        config: DnDConfig to update in-place.
        get_env: Callable to read a string env var.
        get_env_bool: Callable to read a bool env var with default.
        get_env_int: Callable to read an int env var with default.
        get_env_float: Callable to read a float env var with default.
    """
    config.milvus.enabled = get_env_bool("MILVUS_ENABLED", config.milvus.enabled)

    milvus_host = get_env("MILVUS_HOST")
    if milvus_host:
        config.milvus.host = milvus_host

    config.milvus.port = get_env_int("MILVUS_PORT", config.milvus.port)

    milvus_prefix = get_env("MILVUS_COLLECTION_PREFIX")
    if milvus_prefix:
        config.milvus.collection_prefix = milvus_prefix

    milvus_model = get_env("MILVUS_EMBEDDING_MODEL")
    if milvus_model:
        config.milvus.embedding.model = milvus_model

    config.milvus.embedding.dim = get_env_int(
        "MILVUS_EMBEDDING_DIM", config.milvus.embedding.dim
    )
    config.milvus.top_k = get_env_int("MILVUS_TOP_K", config.milvus.top_k)
    config.milvus.similarity_threshold = get_env_float(
        "MILVUS_SIMILARITY_THRESHOLD", config.milvus.similarity_threshold
    )


def _apply_env_sidecar_overrides(
    config: DnDConfig,
    get_env: Any,
    get_env_bool: Any,
    get_env_float: Any,
    get_env_int: Any,
) -> None:
    """Apply sidecar configuration overrides from environment variables.

    Args:
        config: DnDConfig to update in-place.
        get_env: Callable to read a string env var.
        get_env_bool: Callable to read a bool env var with default.
        get_env_float: Callable to read a float env var with default.
        get_env_int: Callable to read an int env var with default.
    """
    sidecar_host = get_env("SIDECAR_HOST")
    if sidecar_host:
        config.sidecar.host = sidecar_host

    config.sidecar.port = get_env_int("SIDECAR_PORT", config.sidecar.port)
    config.sidecar.timeout = get_env_float("SIDECAR_TIMEOUT", config.sidecar.timeout)
    config.sidecar.min_confidence = get_env_float(
        "SIDECAR_MIN_CONFIDENCE", config.sidecar.min_confidence
    )

    log_level = get_env("SIDECAR_LOG_LEVEL")
    if log_level:
        config.sidecar.log_level = log_level.lower()

    secret = get_env("SIDECAR_SECRET")
    if secret:
        config.sidecar.secret = secret

    config.sidecar.reload = get_env_bool("SIDECAR_RELOAD", config.sidecar.reload)


def _apply_env_reactor(assets: ComfyUIAssets, get_env: Any) -> None:
    """Apply optional ReActor filenames from the environment.

    Args:
        assets: The ComfyUI asset bundle to update.
        get_env: Callable to read a string env var.
    """
    swap_model = get_env("COMFYUI_REACTOR_SWAP_MODEL")
    if swap_model:
        assets.reactor.swap_model = swap_model
    face_detection = get_env("COMFYUI_REACTOR_FACE_DETECTION")
    if face_detection:
        assets.reactor.face_detection = face_detection
    node = get_env("COMFYUI_REACTOR_NODE")
    if node:
        assets.reactor.node = node


def _apply_env_comfyui_local(
    local: ComfyUILocal,
    get_env: Any,
    get_env_bool: Any,
    get_env_float: Any,
) -> None:
    """Apply the launch settings for a ComfyUI this host starts itself.

    These mirror what ``start.sh`` reads, so a restarted ComfyUI is the
    same one the deployment started with.

    Args:
        local: The local-process settings to update in place.
        get_env: Callable to read a string env var.
        get_env_bool: Callable to read a bool env var with default.
        get_env_float: Callable to read a float env var with default.
    """
    install_dir = get_env("COMFYUI_DIR")
    if install_dir:
        local.install_dir = install_dir
    extra_args = get_env("COMFYUI_EXTRA_ARGS")
    if extra_args:
        local.extra_args = extra_args
    log_file = get_env("COMFYUI_LOG_FILE")
    if log_file:
        local.log_file = log_file
    local.restart_after_scene = get_env_bool(
        "COMFYUI_RESTART_AFTER_SCENE", local.restart_after_scene
    )
    local.restart_timeout = get_env_float(
        "COMFYUI_RESTART_TIMEOUT", local.restart_timeout
    )


def _apply_env_comfyui_overrides(
    config: DnDConfig,
    get_env: Any,
    get_env_bool: Any,
    get_env_float: Any,
    get_env_int: Any,
) -> None:
    """Apply ComfyUI portrait-service overrides from environment variables.

    Args:
        config: DnDConfig to update in-place.
        get_env: Callable to read a string env var.
        get_env_bool: Callable to read a bool env var with default.
        get_env_float: Callable to read a float env var with default.
        get_env_int: Callable to read an int env var with default.
    """
    config.comfyui.enabled = get_env_bool("COMFYUI_ENABLED", config.comfyui.enabled)
    host = get_env("COMFYUI_HOST")
    if host:
        config.comfyui.endpoint.host = host
    config.comfyui.endpoint.port = get_env_int(
        "COMFYUI_PORT", config.comfyui.endpoint.port
    )
    base_url = get_env("COMFYUI_BASE_URL")
    if base_url:
        config.comfyui.endpoint.base_url = base_url
    config.comfyui.timeout = get_env_float("COMFYUI_TIMEOUT", config.comfyui.timeout)
    _apply_env_comfyui_local(config.comfyui.local, get_env, get_env_bool,
                             get_env_float)

    image_to_prompt_model = get_env("IMAGE_TO_PROMPT_MODEL")
    if image_to_prompt_model:
        config.comfyui.assets.image_to_prompt_model = image_to_prompt_model
    checkpoint = get_env("COMFYUI_CHECKPOINT")
    if checkpoint:
        config.comfyui.assets.checkpoint = checkpoint
    ipadapter_model = get_env("COMFYUI_IPADAPTER_MODEL")
    if ipadapter_model:
        config.comfyui.assets.ipadapter_model = ipadapter_model
    scene_ipadapter = get_env("COMFYUI_SCENE_IPADAPTER_MODEL")
    if scene_ipadapter:
        config.comfyui.assets.scene.ipadapter_model = scene_ipadapter
    clip_vision = get_env("COMFYUI_CLIP_VISION")
    if clip_vision:
        config.comfyui.assets.clip_vision = clip_vision
    _apply_env_reactor(config.comfyui.assets, get_env)
    pose_model = get_env("COMFYUI_POSE_MODEL")
    if pose_model:
        config.comfyui.assets.pose.model = pose_model
    config.comfyui.assets.pose.strength = get_env_float(
        "COMFYUI_POSE_STRENGTH", config.comfyui.assets.pose.strength
    )
    config.comfyui.assets.scene.width = get_env_int(
        "COMFYUI_SCENE_WIDTH", config.comfyui.assets.scene.width
    )
    config.comfyui.assets.scene.height = get_env_int(
        "COMFYUI_SCENE_HEIGHT", config.comfyui.assets.scene.height
    )
    config.comfyui.scene_timeout = get_env_float(
        "COMFYUI_SCENE_TIMEOUT", config.comfyui.scene_timeout
    )

    # Native Ollama API base for unloading models before generation, composed
    # from the authoritative OLLAMA_HOST/OLLAMA_PORT env vars. No fallback: if
    # either is unset the URL stays empty and the unload step is skipped.
    ollama_host = get_env("OLLAMA_HOST")
    ollama_port = get_env("OLLAMA_PORT")
    if ollama_host and ollama_port:
        config.comfyui.ollama_url = f"http://{ollama_host}:{ollama_port}"


def _apply_env_overrides(config: DnDConfig, prefix: str = "") -> DnDConfig:
    """Apply environment variable overrides.

    Args:
        config: Base configuration
        prefix: Environment variable prefix

    Returns:
        Configuration with env overrides applied
    """

    def get_env(key: str, default: Any = None) -> Any:
        """Get environment variable with optional prefix."""
        full_key = f"{prefix}{key}" if prefix else key
        return os.getenv(full_key, default)

    def get_env_bool(key: str, default: bool = False) -> bool:
        """Get boolean environment variable."""
        value = get_env(key)
        if value is None:
            return default
        return value.lower() in ("true", "1", "yes", "on")

    def get_env_int(key: str, default: int) -> int:
        """Get integer environment variable."""
        value = get_env(key)
        if value is None:
            return default
        try:
            return int(value)
        except ValueError:
            return default

    def get_env_float(key: str, default: float) -> float:
        """Get float environment variable."""
        value = get_env(key)
        if value is None:
            return default
        try:
            return float(value)
        except ValueError:
            return default

    # AI configuration
    api_key = get_env("OPENAI_API_KEY")
    if api_key:
        config.ai.api_key = api_key

    base_url = get_env("OPENAI_BASE_URL")
    if base_url:
        config.ai.base_url = base_url

    model = get_env("OPENAI_MODEL")
    if model:
        config.ai.model = model

    config.ai.temperature = get_env_float("AI_TEMPERATURE", config.ai.temperature)
    config.ai.max_tokens = get_env_int("AI_MAX_TOKENS", config.ai.max_tokens)

    _apply_env_model_profiles(config, get_env, get_env_float, get_env_int)

    # RAG configuration
    config.rag.enabled = get_env_bool("RAG_ENABLED", config.rag.enabled)

    wiki_url = get_env("RAG_WIKI_BASE_URL")
    if wiki_url:
        config.rag.wiki_base_url = wiki_url

    rules_url = get_env("RAG_RULES_BASE_URL")
    if rules_url:
        config.rag.rules_base_url = rules_url

    config.rag.cache_ttl = get_env_int("RAG_CACHE_TTL", config.rag.cache_ttl)
    config.rag.max_cache_size = get_env_int("RAG_MAX_CACHE_SIZE", config.rag.max_cache_size)
    config.rag.search_depth = get_env_int("RAG_SEARCH_DEPTH", config.rag.search_depth)
    config.rag.min_relevance = get_env_float("RAG_MIN_RELEVANCE", config.rag.min_relevance)

    sourcebooks = get_env("RAG_SOURCEBOOKS")
    if sourcebooks:
        config.ruleset.sourcebooks = [
            book.strip() for book in str(sourcebooks).split(",") if book.strip()
        ]

    cache_dir = get_env("RAG_CACHE_DIR")
    if cache_dir:
        config.paths.cache_dir = Path(cache_dir)

    _apply_env_milvus_overrides(config, get_env, get_env_bool, get_env_int, get_env_float)
    _apply_env_drupal_overrides(config, get_env)
    _apply_env_sidecar_overrides(config, get_env, get_env_bool, get_env_float, get_env_int)
    _apply_env_comfyui_overrides(
        config, get_env, get_env_bool, get_env_float, get_env_int
    )

    return config


def save_config(config: DnDConfig, path: Optional[Path] = None) -> bool:
    """Save configuration to JSON file.

    Args:
        config: Configuration to save
        path: Optional path, uses config.config_file_path if not provided

    Returns:
        True if save was successful
    """
    save_path = path or config.config_file_path or DEFAULT_CONFIG_FILE

    # Ensure parent directory exists
    save_path.parent.mkdir(parents=True, exist_ok=True)

    # Build config dict (exclude sensitive data like API keys)
    config_dict = {
        "ai": {
            "base_url": config.ai.base_url,
            "model": config.ai.model,
            "temperature": config.ai.temperature,
            "max_tokens": config.ai.max_tokens,
            "enabled": config.ai.enabled,
            # Note: api_key is NOT saved to file for security
            "character_overrides": config.ai.character_overrides,
        },
        "rag": {
            "enabled": config.rag.enabled,
            "wiki_base_url": config.rag.wiki_base_url,
            "rules_base_url": config.rag.rules_base_url,
            "cache_ttl": config.rag.cache_ttl,
            "max_cache_size": config.rag.max_cache_size,
            "search_depth": config.rag.search_depth,
            "min_relevance": config.rag.min_relevance,
        },
        "ruleset": {
            "sourcebooks": config.ruleset.sourcebooks,
        },
        "display": {
            "use_rich": config.display.use_rich,
            "theme": config.display.theme,
            "max_line_width": config.display.max_line_width,
            "enable_tts": config.display.enable_tts,
            "tts_voice": config.display.tts_voice,
            "tts_speed": config.display.tts_speed,
        },
        "paths": {
            "game_data_dir": str(config.paths.game_data_dir),
            "cache_dir": str(config.paths.cache_dir),
        },
        "milvus": {
            "enabled": config.milvus.enabled,
            "host": config.milvus.host,
            "port": config.milvus.port,
            "collection_prefix": config.milvus.collection_prefix,
            "embedding_model": config.milvus.embedding.model,
            "embedding_dim": config.milvus.embedding.dim,
            "top_k": config.milvus.top_k,
            "similarity_threshold": config.milvus.similarity_threshold,
        },
    }

    try:
        with open(save_path, "w", encoding="utf-8") as file:
            json.dump(config_dict, file, indent=2)

        config.mark_clean()
        return True

    except OSError as os_error:
        fs_error = FileSystemError(
            message=f"Failed to save config: {os_error}",
            user_guidance="Check file permissions and disk space."
        )
        display_error(fs_error)
        return False


# Convenience exports
__all__ = [
    "load_config",
    "save_config",
    "DEFAULT_CONFIG_FILE",
]
