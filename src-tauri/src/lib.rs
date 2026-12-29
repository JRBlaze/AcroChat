pub mod relay;
pub mod store;
pub mod studio;
pub fn valid_port(port: u16) -> bool {
    port >= 1024 && port != 3000
}

#[test]
fn never_overlap_sign_in() {
    assert!(valid_port(8787));
    assert!(!valid_port(3000));
    assert!(!valid_port(80));
}
