//! Memorable review names ("cheery-ibis", "brisk-sailing-otter"). Deterministic for a seed and
//! a set of taken names, so a replayed publication keeps the name it already has. The vocabulary
//! never reflects scope, base, branch or file names.

use crate::{bail, Result};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

const ADJECTIVES: [&str; 40] = [
    "amber", "brisk", "calm", "clever", "cosmic", "crisp", "dapper", "eager", "fuzzy", "gentle", "glossy",
    "golden", "hazy", "jolly", "keen", "lively", "lucky", "mellow", "nimble", "plucky", "quiet", "rustic",
    "silky", "snappy", "sunny", "swift", "tidy", "velvet", "witty", "zesty", "bouncy", "breezy", "cheery",
    "dusty", "frosty", "giddy", "humble", "misty", "peppy", "spry",
];
const MODIFIERS: [&str; 20] = [
    "dancing", "gliding", "humming", "leaping", "napping", "painting", "roaming", "singing", "sailing",
    "skating", "sketching", "soaring", "spinning", "wandering", "whistling", "juggling", "drifting",
    "tumbling", "twirling", "weaving",
];
const NOUNS: [&str; 40] = [
    "badger", "beaver", "bison", "comet", "cricket", "dolphin", "falcon", "ferret", "finch", "fox", "gecko",
    "heron", "ibis", "koala", "lemur", "lynx", "marmot", "newt", "otter", "owl", "panda", "penguin",
    "puffin", "quokka", "raven", "robin", "salmon", "sparrow", "tapir", "toucan", "walrus", "wombat", "yak",
    "zebra", "acorn", "biscuit", "bramble", "clover", "pebble", "willow",
];

fn pick<'a>(list: &[&'a str], n: u64) -> &'a str {
    list[(n % list.len() as u64) as usize]
}

pub fn generate_review_name<'a>(seed: &str, taken: impl IntoIterator<Item = &'a str>) -> Result<String> {
    let used: HashSet<String> = taken.into_iter().map(|n| n.trim().to_lowercase()).collect();
    let digest = Sha256::digest(seed.as_bytes());
    let word = |i: usize| u32::from_be_bytes([digest[i], digest[i + 1], digest[i + 2], digest[i + 3]]) as u64;
    let (a, b, c) = (word(0), word(4), word(8));
    let three = digest[12] & 1 == 1;
    let span = (ADJECTIVES.len() * NOUNS.len() * MODIFIERS.len()) as u64;
    let per = ADJECTIVES.len() as u64;
    for step in 0..span {
        let name = if three {
            format!(
                "{}-{}-{}",
                pick(&ADJECTIVES, a + step),
                pick(&MODIFIERS, b + step / per),
                pick(&NOUNS, c + step)
            )
        } else {
            format!("{}-{}", pick(&ADJECTIVES, a + step), pick(&NOUNS, c + step / per))
        };
        if !used.contains(&name) {
            return Ok(name);
        }
    }
    bail!("No unused review name is available")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_and_avoids_taken() {
        let first = generate_review_name("review-abc", []).unwrap();
        assert_eq!(first, generate_review_name("review-abc", []).unwrap());
        let second = generate_review_name("review-abc", [first.as_str()]).unwrap();
        assert_ne!(first, second);
        assert!(first.split('-').count() >= 2);
    }
}
