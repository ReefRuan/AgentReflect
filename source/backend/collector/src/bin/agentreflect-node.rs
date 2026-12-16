#[cfg(any(feature = "worker", feature = "receiver"))]
fn main() {
    if let Err(error) = agentreflect_collector::node::run() {
        eprintln!("agentreflect-node: {error}");
        std::process::exit(1);
    }
}

#[cfg(not(any(feature = "worker", feature = "receiver")))]
fn main() {
    eprintln!("agentreflect-node requires the worker or receiver feature");
    std::process::exit(2);
}
