//! Consertos de texto ao redor do tokenizador, sem tocar no modelo.
//!
//! O tokenizador de origem (inglês) não conhece muitas letras acentuadas e transforma o que
//! não conhece em `<unk>`. Já o de destino não tem algumas maiúsculas acentuadas (mas tem as
//! minúsculas), então o modelo aprende a emitir `<unk>` no lugar delas — e o app via `⁇`.

/// Maiúsculas acentuadas ausentes do vocabulário de destino; as minúsculas existem.
const MISSING_UPPERCASE: [char; 10] = ['À', 'Â', 'Ã', 'Ç', 'Ê', 'Í', 'Ó', 'Ô', 'Õ', 'Ú'];

/// Peças de um caractere que existem no vocabulário de destino, usadas como marcador durante
/// a decodificação. A primeira que não aparecer nos tokens da frase é escolhida.
pub const SENTINELS: [char; 9] = ['°', '»', '«', '–', '—', '“', '”', '‘', '’'];

pub const UNKNOWN_TOKEN: &str = "<unk>";

/// Letra latina acentuada ou especial dobrada para ASCII. `None` = já é ASCII ou não é letra
/// tratada aqui.
fn fold_letter(c: char) -> Option<&'static str> {
    Some(match c {
        'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'Ā' | 'Ă' | 'Ą' => "A",
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
        'Æ' => "AE",
        'æ' => "ae",
        'Ç' | 'Ć' | 'Ĉ' | 'Ċ' | 'Č' => "C",
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => "c",
        'Ð' | 'Ď' | 'Đ' | 'Ĥ' => "D",
        'ð' | 'ď' | 'đ' | 'ĥ' => "d",
        'È' | 'É' | 'Ê' | 'Ë' | 'Ē' | 'Ĕ' | 'Ė' | 'Ę' | 'Ě' => "E",
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => "e",
        'Ĝ' | 'Ğ' | 'Ġ' | 'Ģ' => "G",
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => "g",
        'Ħ' => "H",
        'ħ' => "h",
        'Ì' | 'Í' | 'Î' | 'Ï' | 'Ĩ' | 'Ī' | 'Ĭ' | 'Į' | 'İ' => "I",
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => "i",
        'Ĳ' => "IJ",
        'ĳ' => "ij",
        'Ĵ' => "J",
        'ĵ' => "j",
        'Ķ' => "K",
        'ķ' => "k",
        'Ĺ' | 'Ļ' | 'Ľ' | 'Ŀ' | 'Ł' => "L",
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => "l",
        'Ñ' | 'Ń' | 'Ņ' | 'Ň' => "N",
        'ñ' | 'ń' | 'ņ' | 'ň' => "n",
        'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'Ō' | 'Ŏ' | 'Ő' => "O",
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => "o",
        'Œ' => "OE",
        'œ' => "oe",
        'Ŕ' | 'Ŗ' | 'Ř' => "R",
        'ŕ' | 'ŗ' | 'ř' => "r",
        'Ś' | 'Ŝ' | 'Ş' | 'Š' => "S",
        'ś' | 'ŝ' | 'ş' | 'š' => "s",
        'ß' => "ss",
        'Ţ' | 'Ť' | 'Ŧ' => "T",
        'ţ' | 'ť' | 'ŧ' => "t",
        'Ù' | 'Ú' | 'Û' | 'Ü' | 'Ũ' | 'Ū' | 'Ŭ' | 'Ů' | 'Ű' | 'Ų' => "U",
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => "u",
        'Ŵ' => "W",
        'ŵ' => "w",
        'Ý' | 'Ÿ' => "Y",
        'ý' | 'ÿ' => "y",
        'Ŷ' => "Y",
        'ŷ' => "y",
        'Ź' | 'Ż' | 'Ž' => "Z",
        'ź' | 'ż' | 'ž' => "z",
        'Þ' => "TH",
        'þ' => "th",
        _ => return None,
    })
}

/// Pontuação e espaços especiais que o tokenizador de origem também pode não conhecer.
fn fold_symbol(c: char) -> Option<&'static str> {
    Some(match c {
        '‘' | '’' | '‚' | '‛' | '′' => "'",
        '“' | '”' | '„' | '‟' | '″' => "\"",
        '–' | '—' | '―' | '−' => "-",
        '…' => "...",
        '\u{a0}' | '\u{2007}' | '\u{202f}' => " ",
        '\u{ad}' | '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{feff}' => "",
        _ => return None,
    })
}

/// Prepara o texto de origem: troca letras/pontuação que o tokenizador não conhece por
/// equivalentes ASCII e guarda `(dobrado, original)` das palavras alteradas para restaurar
/// depois (nomes como `Saïd`).
pub fn fold_source(line: &str) -> (String, Vec<(String, String)>) {
    let mut folded = String::with_capacity(line.len());
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut original_word = String::new();
    let mut folded_word = String::new();
    let mut changed = false;

    let flush = |pairs: &mut Vec<(String, String)>,
                 original_word: &mut String,
                 folded_word: &mut String,
                 changed: &mut bool| {
        if *changed && !folded_word.is_empty() {
            let pair = (folded_word.clone(), original_word.clone());
            if !pairs.contains(&pair) {
                pairs.push(pair);
            }
        }
        original_word.clear();
        folded_word.clear();
        *changed = false;
    };

    for c in line.chars() {
        if c.is_alphabetic() {
            original_word.push(c);
            if let Some(replacement) = fold_letter(c) {
                folded_word.push_str(replacement);
                folded.push_str(replacement);
                changed = true;
            } else {
                folded_word.push(c);
                folded.push(c);
            }
        } else {
            flush(&mut pairs, &mut original_word, &mut folded_word, &mut changed);
            match fold_symbol(c) {
                Some(replacement) => folded.push_str(replacement),
                None => folded.push(c),
            }
        }
    }
    flush(&mut pairs, &mut original_word, &mut folded_word, &mut changed);
    (folded, pairs)
}

/// Troca de volta, no texto traduzido, as palavras dobradas que aparecerem iguais às do
/// original (ex.: `Said` → `Saïd`).
pub fn restore_source_words(text: &str, pairs: &[(String, String)]) -> String {
    if pairs.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    let flush = |out: &mut String, word: &mut String| {
        if let Some((_, original)) = pairs.iter().find(|(folded, _)| folded == word) {
            out.push_str(original);
        } else {
            out.push_str(word);
        }
        word.clear();
    };
    for c in text.chars() {
        if c.is_alphabetic() {
            word.push(c);
        } else {
            flush(&mut out, &mut word);
            out.push(c);
        }
    }
    flush(&mut out, &mut word);
    out
}

fn alphabetic_piece(piece: &str) -> bool {
    !piece.is_empty() && piece.chars().all(|c| c.is_alphabetic())
}

/// Limites dos tokens da mesma palavra em volta de `at`, sem incluir pontuação.
fn word_bounds(tokens: &[String], at: usize) -> (usize, usize) {
    let mut start = at;
    while start > 0 {
        let token = tokens[start - 1].as_str();
        if token == UNKNOWN_TOKEN {
            break;
        }
        if let Some(rest) = token.strip_prefix('▁') {
            if rest.is_empty() || alphabetic_piece(rest) {
                start -= 1;
            }
            break;
        }
        if alphabetic_piece(token) {
            start -= 1;
        } else {
            break;
        }
    }
    let mut end = at + 1;
    while end < tokens.len() {
        let token = tokens[end].as_str();
        if token == UNKNOWN_TOKEN || token.contains('▁') || !alphabetic_piece(token) {
            break;
        }
        end += 1;
    }
    (start, end)
}

/// Para cada `<unk>` nos tokens de saída, tenta adivinhar qual maiúscula acentuada faltou:
/// testa as dez letras ausentes e aceita a que forma uma palavra conhecida inteiriça no
/// vocabulário de destino (ex.: `<unk>dio` → `Ó`, porque `ódio` existe).
pub fn plan_unknown_repairs(tokens: &[String], known_word: impl Fn(&str) -> bool) -> Vec<Option<char>> {
    let mut repairs = vec![None; tokens.len()];
    for (at, token) in tokens.iter().enumerate() {
        if token != UNKNOWN_TOKEN {
            continue;
        }
        let (start, end) = word_bounds(tokens, at);
        for letter in MISSING_UPPERCASE {
            let mut candidate = String::new();
            for (index, piece) in tokens.iter().enumerate().take(end).skip(start) {
                if index == at {
                    candidate.push(letter);
                } else {
                    candidate.push_str(piece.trim_start_matches('▁'));
                }
            }
            let word = format!("▁{}", candidate.to_lowercase());
            if known_word(&word) {
                repairs[at] = Some(letter);
                break;
            }
        }
    }
    repairs
}

/// Troca os `<unk>` já resolvidos pelo caractere marcador, devolvendo as letras na ordem em
/// que aparecem. Os não resolvidos continuam `<unk>` (o app apaga o `⁇` como antes).
pub fn apply_unknown_repairs(tokens: &mut [String], repairs: &[Option<char>], sentinel: char) -> Vec<char> {
    let mut letters = Vec::new();
    for (token, repair) in tokens.iter_mut().zip(repairs) {
        if let Some(letter) = repair {
            *token = sentinel.to_string();
            letters.push(*letter);
        }
    }
    letters
}

/// Devolve as letras aos lugares onde o marcador apareceu na frase decodificada.
pub fn splice_repairs(decoded: &str, sentinel: char, letters: &[char]) -> String {
    if letters.is_empty() {
        return decoded.to_string();
    }
    let mut replacements = letters.iter();
    let mut out = String::with_capacity(decoded.len());
    for c in decoded.chars() {
        if c == sentinel {
            if let Some(letter) = replacements.next() {
                out.push(*letter);
                continue;
            }
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests;
