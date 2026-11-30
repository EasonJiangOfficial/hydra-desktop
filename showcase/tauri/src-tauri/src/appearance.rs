//! Local mirror of the appearance selected in Hydra Settings. The launcher and offline windows
//! can use it before the hosted page or the sidecar starts.
use std::{fs, io, path::Path};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Appearance {
    #[default]
    Light,
    Dark,
}

impl Appearance {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    pub(crate) fn read(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|value| Self::parse(&value))
            .unwrap_or_default()
    }

    pub(crate) fn persist(self, path: &Path) -> io::Result<()> {
        if Self::read(path) == self {
            return Ok(());
        }
        if let Some(directory) = path.parent() {
            fs::create_dir_all(directory)?;
        }
        let pending = path.with_extension(format!("tmp-{}", std::process::id()));
        let result = fs::write(&pending, self.name()).and_then(|()| fs::rename(&pending, path));
        if result.is_err() {
            let _ = fs::remove_file(pending);
        }
        result
    }

    pub(crate) fn bundled_script(self) -> String {
        format!(
            r#"(() => {{
                if (window.top !== window || location.protocol !== 'tauri:' || location.host !== 'localhost'
                    || !['/panel/index.html', '/onboarding/index.html', '/launch/index.html', '/desktop.html'].includes(location.pathname)) return;
                const apply = () => {{ document.documentElement.dataset.theme = '{}'; }};
                if (document.documentElement) apply();
                else {{
                    const observer = new MutationObserver(() => {{
                        if (!document.documentElement) return;
                        observer.disconnect();
                        apply();
                    }});
                    observer.observe(document, {{ childList: true }});
                }}
            }})();"#,
            self.name(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_light_until_the_first_valid_selection_and_reopens_offline() {
        let directory =
            std::env::temp_dir().join(format!("hydra-appearance-test-{}", std::process::id()));
        let file = directory.join("appearance");
        fs::create_dir(&directory).unwrap();
        assert_eq!(Appearance::read(&file), Appearance::Light);
        fs::write(&file, "dark\ninvalid").unwrap();
        assert_eq!(Appearance::read(&file), Appearance::Light);
        Appearance::Dark.persist(&file).unwrap();
        Appearance::Dark.persist(&file).unwrap();
        assert_eq!(Appearance::read(&file), Appearance::Dark);
        assert!(Appearance::read(&file)
            .bundled_script()
            .contains("dataset.theme = 'dark'"));
        Appearance::Light.persist(&file).unwrap();
        assert_eq!(Appearance::read(&file), Appearance::Light);
        fs::remove_dir_all(directory).unwrap();
    }
}
