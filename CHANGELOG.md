# Changelog

## 1.0.0 (2026-12-27)


### Bug Fixes

* **hooks:** keep the pre-commit formatter off files with unstaged edits ([43f3180](https://github.com/chaibuilder/core/commit/43f3180429e5e9f56dc0c6d3caa9c7a82c83f6b3))
* **render:** sanitize raw-HTML bindings for HTML attribute and URL context ([#860](https://github.com/chaibuilder/core/issues/860)) ([0de0b80](https://github.com/chaibuilder/core/commit/0de0b80c408f8e5ce62637c9a3a0a665679c6314))
* **sync:** harden sync:src and carry the root files it is judged on ([395e161](https://github.com/chaibuilder/core/commit/395e1619b8392ea1b40d3ab60b7f150b7e483e12))
* **sync:** list the shared tree through git so ignored artifacts are skipped ([30cffc4](https://github.com/chaibuilder/core/commit/30cffc44ec091c7846886e31932bdec6a1732fdd))
* **types:** clear the typecheck backlog and make Typecheck blocking ([#821](https://github.com/chaibuilder/core/issues/821)) ([58344a3](https://github.com/chaibuilder/core/commit/58344a36077abd77de58bc76d04bd43e41246b31))


### Refactors

* add the edition contract next to the edition files ([cc26abd](https://github.com/chaibuilder/core/commit/cc26abd2c2318abcc6df4c397a8e1869dd16a3df))
* add the edition layer ahead of the first sync from pro ([6619193](https://github.com/chaibuilder/core/commit/66191938e7b83d84719a53856af0bcaa2745315f))
* add the edition layer ahead of the first sync from pro ([#829](https://github.com/chaibuilder/core/issues/829)) ([a54f83e](https://github.com/chaibuilder/core/commit/a54f83e48dd5e88d79d3a585938a0caa2154c4a8))
* unify the version defines as __CHAI_VERSION__ and __CHAI_BUNDLED__ ([8b645e2](https://github.com/chaibuilder/core/commit/8b645e28e94308a1e8823e08f39c0fa4f5edfe60))
