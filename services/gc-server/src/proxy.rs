//! Which client address a request came from, when the server sits behind a
//! reverse proxy (Caddy, nginx).
//!
//! `X-Forwarded-For` is a list each proxy appends to, so only its right end
//! can be trusted: everything to the left of the last trusted proxy's entry
//! was written by the client, who can put any address there. The header is
//! therefore believed only when the TCP peer is a trusted proxy, and read
//! from the right, skipping trusted proxies, to the first address that is
//! not one. A client that reaches the server's port directly, bypassing the
//! proxy, is not a trusted peer, so its header is ignored.

use crate::config::Config;
use axum::http::HeaderMap;
use std::net::{IpAddr, Ipv6Addr};

/// An address range in CIDR notation, such as `10.0.0.0/8` or `::1/128`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Net {
    addr: IpAddr,
    prefix: u8,
}

impl Net {
    pub fn parse(s: &str) -> Result<Self, String> {
        let s = s.trim();
        let (addr, prefix) = match s.split_once('/') {
            Some((a, p)) => (a, Some(p)),
            None => (s, None),
        };
        let addr: IpAddr = addr
            .parse()
            .map_err(|_| format!("`{s}` is not an IP address or CIDR range"))?;
        let max = if addr.is_ipv4() { 32 } else { 128 };
        let prefix = match prefix {
            None => max,
            Some(p) => p
                .parse::<u8>()
                .ok()
                .filter(|p| *p <= max)
                .ok_or_else(|| format!("`{s}` has a bad prefix length"))?,
        };
        Ok(Net { addr, prefix })
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        match (self.addr, canonical(ip)) {
            (IpAddr::V4(net), IpAddr::V4(ip)) => {
                let mask = u32::MAX
                    .checked_shl(32 - u32::from(self.prefix))
                    .unwrap_or(0);
                u32::from(net) & mask == u32::from(ip) & mask
            }
            (IpAddr::V6(net), IpAddr::V6(ip)) => {
                let mask = u128::MAX
                    .checked_shl(128 - u32::from(self.prefix))
                    .unwrap_or(0);
                u128::from(net) & mask == u128::from(ip) & mask
            }
            _ => false,
        }
    }
}

/// An IPv4-mapped IPv6 address (`::ffff:10.0.0.1`, as a dual-stack socket
/// reports an IPv4 peer) as plain IPv4.
fn canonical(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        v4 => v4,
    }
}

/// What limits per address count a client by: its IPv4 address, or the /64 its
/// IPv6 address is in. A home, or a class on one Wi-Fi, has a whole /64, and a
/// single device can use a new address of it for every call.
pub fn address_key(ip: &str) -> String {
    match ip.parse::<IpAddr>().map(canonical) {
        Ok(IpAddr::V6(v6)) => {
            let [a, b, c, d, ..] = v6.segments();
            format!("{}/64", Ipv6Addr::new(a, b, c, d, 0, 0, 0, 0))
        }
        Ok(v4) => v4.to_string(),
        Err(_) => ip.to_string(),
    }
}

/// Trusted when `GC_TRUSTED_PROXIES` is not set: a proxy on the same machine
/// or in the same Docker network.
const DEFAULT_TRUSTED: [&str; 6] = [
    "127.0.0.0/8",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "::1/128",
    "fc00::/7",
];

/// `GC_TRUST_PROXY` and `GC_TRUSTED_PROXIES`, parsed once at start.
#[derive(Debug, Clone)]
pub struct ProxyTrust {
    enabled: bool,
    nets: Vec<Net>,
}

impl ProxyTrust {
    pub fn from_config(c: &Config) -> Result<Self, String> {
        let given: Vec<&str> = c
            .trusted_proxies
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        let nets = if given.is_empty() {
            DEFAULT_TRUSTED.iter().map(|s| Net::parse(s)).collect()
        } else {
            given
                .into_iter()
                .map(Net::parse)
                .collect::<Result<Vec<_>, _>>()
        }
        .map_err(|e| format!("GC_TRUSTED_PROXIES: {e}"))?;
        Ok(ProxyTrust {
            enabled: c.trust_proxy,
            nets,
        })
    }

    /// No proxy: the TCP peer is the client.
    pub fn off() -> Self {
        ProxyTrust {
            enabled: false,
            nets: Vec::new(),
        }
    }

    fn trusts(&self, ip: IpAddr) -> bool {
        self.nets.iter().any(|n| n.contains(ip))
    }

    /// Whether `X-Forwarded-*` headers may be believed for this TCP peer.
    pub fn trusts_peer(&self, peer: Option<IpAddr>) -> bool {
        self.enabled && peer.is_some_and(|p| self.trusts(p))
    }

    /// The client's address, given the TCP peer and the request headers.
    pub fn client_ip(&self, headers: &HeaderMap, peer: Option<IpAddr>) -> String {
        let fallback = || {
            peer.map(|p| canonical(p).to_string())
                .unwrap_or_else(|| "unknown".into())
        };
        let Some(peer) = peer else {
            return fallback();
        };
        if !self.enabled || !self.trusts(peer) {
            return fallback();
        }
        // Several headers count as one list, in order.
        let entries: Vec<&str> = headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let mut nearest = None;
        for entry in entries.iter().rev() {
            let Ok(ip) = entry.parse::<IpAddr>() else {
                // Not written by a proxy we trust: stop at what we know.
                break;
            };
            let ip = canonical(ip);
            nearest = Some(ip);
            if !self.trusts(ip) {
                return ip.to_string();
            }
        }
        // Every hop was a trusted proxy (a client on the private network
        // itself), or there was no usable header.
        nearest.map(|ip| ip.to_string()).unwrap_or_else(fallback)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    fn xff(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for v in values {
            h.append("x-forwarded-for", HeaderValue::from_str(v).unwrap());
        }
        h
    }

    fn trust(enabled: bool, nets: &[&str]) -> ProxyTrust {
        ProxyTrust {
            enabled,
            nets: nets.iter().map(|n| Net::parse(n).unwrap()).collect(),
        }
    }

    fn default_trust() -> ProxyTrust {
        trust(true, &DEFAULT_TRUSTED)
    }

    #[test]
    fn a_limit_counts_an_ipv6_network_as_one_address() {
        assert_eq!(address_key("203.0.113.7"), "203.0.113.7");
        assert_eq!(address_key("::ffff:203.0.113.7"), "203.0.113.7");
        assert_eq!(address_key("2001:db8:1:2::1"), "2001:db8:1:2::/64");
        assert_eq!(address_key("2001:db8:1:2:a:b:c:d"), "2001:db8:1:2::/64");
        assert_eq!(address_key("2001:db8:1:3::1"), "2001:db8:1:3::/64");
        assert_eq!(address_key("unknown"), "unknown");
    }

    #[test]
    fn ranges() {
        let n = Net::parse("172.16.0.0/12").unwrap();
        assert!(n.contains(ip("172.31.255.255")));
        assert!(!n.contains(ip("172.32.0.1")));
        assert!(n.contains(ip("::ffff:172.20.0.1")));
        assert!(Net::parse("203.0.113.7")
            .unwrap()
            .contains(ip("203.0.113.7")));
        assert!(Net::parse("0.0.0.0/0").unwrap().contains(ip("8.8.8.8")));
        assert!(Net::parse("fc00::/7").unwrap().contains(ip("fd12::1")));
        assert!(!Net::parse("fc00::/7").unwrap().contains(ip("2001:db8::1")));
        assert!(Net::parse("10.0.0.0/33").is_err());
        assert!(Net::parse("caddy").is_err());
    }

    #[test]
    fn behind_caddy_the_client_is_the_address_caddy_wrote() {
        // Caddy on the same VM connects from loopback and writes the client.
        let t = default_trust();
        let h = xff(&["198.51.100.20"]);
        assert_eq!(t.client_ip(&h, Some(ip("127.0.0.1"))), "198.51.100.20");
    }

    #[test]
    fn a_forged_entry_on_the_left_is_ignored() {
        // The client sent "1.1.1.1"; a proxy that appends wrote the real address after it.
        let t = default_trust();
        let h = xff(&["1.1.1.1, 198.51.100.20"]);
        assert_eq!(t.client_ip(&h, Some(ip("172.18.0.2"))), "198.51.100.20");
        let h = xff(&["1.1.1.1", "198.51.100.20"]);
        assert_eq!(t.client_ip(&h, Some(ip("172.18.0.2"))), "198.51.100.20");
    }

    #[test]
    fn a_client_that_bypasses_the_proxy_cannot_choose_its_address() {
        // Straight to the server's port from the internet: the header is not believed.
        let t = default_trust();
        let h = xff(&["1.1.1.1"]);
        assert_eq!(t.client_ip(&h, Some(ip("203.0.113.9"))), "203.0.113.9");
    }

    #[test]
    fn trusted_hops_are_skipped_from_the_right() {
        // Cloudflare -> Caddy -> server, with Cloudflare's range trusted.
        let t = trust(true, &["127.0.0.0/8", "173.245.48.0/20"]);
        let h = xff(&["6.6.6.6, 198.51.100.20, 173.245.48.5"]);
        assert_eq!(t.client_ip(&h, Some(ip("127.0.0.1"))), "198.51.100.20");
    }

    #[test]
    fn off_means_the_peer() {
        let t = trust(false, &DEFAULT_TRUSTED);
        let h = xff(&["198.51.100.20"]);
        assert_eq!(t.client_ip(&h, Some(ip("127.0.0.1"))), "127.0.0.1");
        assert_eq!(ProxyTrust::off().client_ip(&h, None), "unknown");
    }

    #[test]
    fn garbage_and_missing_headers_fall_back_safely() {
        let t = default_trust();
        assert_eq!(
            t.client_ip(&HeaderMap::new(), Some(ip("127.0.0.1"))),
            "127.0.0.1"
        );
        let h = xff(&["not-an-ip"]);
        assert_eq!(t.client_ip(&h, Some(ip("127.0.0.1"))), "127.0.0.1");
        // Garbage left of a good entry is never reached.
        let h = xff(&["evil, 198.51.100.20"]);
        assert_eq!(t.client_ip(&h, Some(ip("127.0.0.1"))), "198.51.100.20");
    }

    #[test]
    fn a_client_on_the_private_network_is_named_as_itself() {
        // Office LAN -> Caddy: every hop is trusted, so the client is the leftmost known address.
        let t = default_trust();
        let h = xff(&["192.168.1.40"]);
        assert_eq!(t.client_ip(&h, Some(ip("127.0.0.1"))), "192.168.1.40");
    }

    #[test]
    fn mapped_peers_are_matched_as_ipv4() {
        let t = default_trust();
        let h = xff(&["198.51.100.20"]);
        assert_eq!(
            t.client_ip(&h, Some(ip("::ffff:127.0.0.1"))),
            "198.51.100.20"
        );
        let off = trust(false, &[]);
        assert_eq!(
            off.client_ip(&h, Some(ip("::ffff:203.0.113.9"))),
            "203.0.113.9"
        );
    }
}
