
use super::*;

fn pieces(list: &[&str]) -> Vec<String> {
    list.iter().map(|piece| (*piece).to_string()).collect()
}

#[test]
fn dobra_acentos_e_restaura_nomes_que_o_modelo_manteve() {
    let (folded, pairs) = fold_source("Can't you see, Saïd? Zoë's here.");
    assert_eq!(folded, "Can't you see, Said? Zoe's here.");
    assert_eq!(
        restore_source_words("Não vê, Said? A Zoe está aqui.", &pairs),
        "Não vê, Saïd? A Zoë está aqui."
    );
}

#[test]
fn dobra_pontuacao_especial_sem_precisar_restaurar() {
    let (folded, pairs) = fold_source("“Ótimo…” — disse ela.\u{a0}Straße");
    assert_eq!(folded, "\"Otimo...\" - disse ela. Strasse");
    assert_eq!(restore_source_words("— disse ela.", &pairs), "— disse ela.");
}

#[test]
fn texto_ja_ascii_nao_muda() {
    let (folded, pairs) = fold_source("Hello, world! Nothing to fix.");
    assert_eq!(folded, "Hello, world! Nothing to fix.");
    assert!(pairs.is_empty());
    assert_eq!(restore_source_words("Olá, mundo!", &pairs), "Olá, mundo!");
}

#[test]
fn adivinha_maiusculas_acentuadas_em_varias_posicoes_da_palavra() {
    let known = |word: &str| {
        matches!(word, "▁ódio" | "▁último" | "▁código" | "▁câmara" | "▁índio" | "▁à")
    };
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁", "<unk>", "DI", "O"]), known),
        vec![None, Some('Ó'), None, None]
    );
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁", "<unk>", "dio"]), known),
        vec![None, Some('Ó'), None]
    );
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁", "<unk>", "ltimo", "."]), known),
        vec![None, Some('Ú'), None, None]
    );
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁C", "<unk>", "DIGO"]), known),
        vec![None, Some('Ó'), None]
    );
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁C", "<unk>", "MARA"]), known),
        vec![None, Some('Â'), None]
    );
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁", "<unk>"]), known),
        vec![None, Some('À')]
    );
}

#[test]
fn nao_inventa_letra_quando_nao_reconhece_a_palavra() {
    let known = |word: &str| word == "▁ódio";
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁", "<unk>", "xyz"]), known),
        vec![None, None, None]
    );
    // `<unk>` no meio de um nome estranho: não mexe.
    assert_eq!(
        plan_unknown_repairs(&pieces(&["▁Sa", "<unk>", "d"]), known),
        vec![None, None, None]
    );
}

#[test]
fn marcador_devolve_as_letras_na_ordem_certa_e_mantem_o_resto() {
    let tokens = pieces(&["▁", "<unk>", "DI", "O", "▁", "<unk>", "ltimo", "▁", "<unk>", "xyz"]);
    let known = |word: &str| matches!(word, "▁ódio" | "▁último");
    let repairs = plan_unknown_repairs(&tokens, known);
    let mut marked = tokens.clone();
    let letters = apply_unknown_repairs(&mut marked, &repairs, '°');
    assert_eq!(letters, vec!['Ó', 'Ú']);
    assert_eq!(
        marked,
        pieces(&["▁", "°", "DI", "O", "▁", "°", "ltimo", "▁", "<unk>", "xyz"])
    );
    assert_eq!(
        splice_repairs("°DIO °ltimo ⁇ xyz", '°', &letters),
        "ÓDIO Último ⁇ xyz"
    );
}
