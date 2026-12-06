use crate::config::AppConfig;

pub fn render_app_html(cfg: &AppConfig) -> String {
    let wiki_port = cfg.port_web;
    let default_preset = &cfg.default_label_preset;
    let template = std::env::var("BENCHBEAR_UI_HTML")
        .ok()
        .filter(|p| !p.trim().is_empty())
        .and_then(|p| std::fs::read_to_string(p).ok())
        .unwrap_or_else(|| include_str!("ui_page.html").to_string());
    template
        .replace("__WIKI_PORT__", &wiki_port.to_string())
        .replace("__DEFAULT_PRESET__", default_preset)
}
