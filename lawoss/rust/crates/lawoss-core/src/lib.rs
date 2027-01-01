//! Pure LAWOSS utilities (WP 1.3 of docs/rust/PORTING.md). Each module mirrors one TypeScript
//! module byte for byte and is checked against it by a parity script in `lawoss/rust/parity/`.

pub mod audit;
pub mod diff3;
pub mod frontmatter;
pub mod hash;
pub mod jsonc;
pub mod jsonc_edit;
pub mod jsonc_file;
pub mod line_diff;
pub mod locale_compare;
pub mod path_key;
pub mod text_merge;
pub mod wiki_properties;
pub mod yaml;
pub mod yaml2;
pub mod yaml_stringify;
