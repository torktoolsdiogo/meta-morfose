/*!
 * Assistente Tork — liga o chat do site à IA (Gemini, via Cloudflare Worker)
 * Projeto META-MORFOSE
 *
 * COMO LIGAR
 *   1. Cole a URL do seu Worker em WORKER_URL, logo abaixo.
 *   2. No index.html, antes de </body> e DEPOIS do script principal, coloque:
 *        <script src="base-produtos/vollekz-base.js"></script>
 *        <script src="agente-ia.js"></script>
 *
 * Com WORKER_URL vazio (ou se o Worker/Gemini cair), o chat continua no
 * modo guiado de sempre. Nada no layout muda.
 *
 * Este arquivo usa do script principal: CONFIG_AGENTE, AG, BASE, addMsg,
 * mdLinks, track, registrarPergunta e a função respostaIA (que ele substitui).
 */
(function () {
  "use strict";

  // >>> COLE AQUI A URL DO WORKER (ex.: "https://assistente-tork.seu-usuario.workers.dev")
  var WORKER_URL = "https://assistente-tork.diogo-lopes-1b2.workers.dev";

  if (window.TORK_IA_URL) WORKER_URL = window.TORK_IA_URL; // opcional: definir antes deste script
  if (!WORKER_URL) { console.info("[agente-ia] WORKER_URL vazio: chat no modo guiado."); return; }
  if (typeof CONFIG_AGENTE === "undefined" || typeof AG === "undefined" || typeof addMsg !== "function" || typeof mdLinks !== "function") {
    console.warn("[agente-ia] não achei o chat do site (CONFIG_AGENTE/AG/addMsg). Confira se este script vem depois do script principal.");
    return;
  }

  /* ---------- bases ---------- */
  var BASE_P = (window.TORK_PRODUTOS && window.TORK_PRODUTOS.produtos) || [];
  var VK = (window.TORK_VOLLEKZ && window.TORK_VOLLEKZ.produtos) || {};
  var POR_SKU = {};
  BASE_P.forEach(function (p) { POR_SKU[String(p.sku)] = p; });
  // produtos Vollekz que não estão na base de preços (ex.: anúncios só no ML ou inativos)
  Object.keys(VK).forEach(function (sku) {
    if (!POR_SKU[sku]) POR_SKU[sku] = { sku: sku, nome: VK[sku].nome, marca: "Vollekz", categoria: VK[sku].categoria, ofertas: [] };
  });
  var TODOS = Object.keys(POR_SKU).map(function (k) { return POR_SKU[k]; });
  // produtos de demonstração do site (QR code) -> SKU da base
  var DEMO_SKU = { "VK-SNOW": "50115", "VK-F550": "50324" };

  var sem = function (t) { return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); };
  var STOP = new Set(("de da do das dos para com sem que uma um uns umas qual quais quero preciso procuro tem tenho voce voces gostaria queria ver " +
    "mostra mostrar sobre pra por favor em no na nos nas ao os as meu minha seu sua isso esse essa este esta ate mais menos muito pouco " +
    "ser ter fazer ola oi onde comprar compra preco precos valor valores quanto custa barato link loja mercado livre shopee magalu amazon " +
    "como usar uso potencia watts litro litros capacidade peso tamanho medida medidas bico bicos rpm vazao voltagem tecnica tecnicas " +
    "especificacao especificacoes ficha acompanha vem serve funciona bom boa melhor indica indicar recomenda recomendar ele ela dele dela").split(" "));
  var IDX = TODOS.map(function (p) {
    var v = VK[String(p.sku)] || {};
    return {
      p: p, s: String(p.sku),
      n: sem(p.nome + " " + (p.marca || "")),
      d: sem([p.categoria, p.descricao_curta, p.ficha_tecnica, v.categoria, v.descricao || "",
        (v.faq || []).map(function (f) { return f[0]; }).join(" ")].join(" ")),
      vk: !!VK[String(p.sku)]
    };
  });
  function termos(t) { return sem(t).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2 && !STOP.has(w); }); }
  function buscarIA(textos, n) {
    var ws = []; textos.forEach(function (t) { ws = ws.concat(termos(t)); });
    ws = Array.from(new Set(ws)); if (!ws.length) return [];
    var res = [];
    IDX.forEach(function (it) {
      var sc = 0;
      ws.forEach(function (w) {
        var st = w.length > 4 && /s$/.test(w) ? w.slice(0, -1) : w;
        if (it.s === w) sc += 10; else if (it.n.indexOf(st) >= 0) sc += 3; else if (it.d.indexOf(st) >= 0) sc += 1;
      });
      if (sc >= 3) res.push([sc + (it.vk ? 1 : 0), it.p]); // desempate a favor da marca própria
    });
    res.sort(function (a, b) { return b[0] - a[0] || (a[1].menor_preco || 1e9) - (b[1].menor_preco || 1e9); });
    return res.slice(0, n || 5).map(function (x) { return x[1]; });
  }
  function skuDe(p) {
    if (!p) return null;
    var k = String(p.baseSku || DEMO_SKU[p.id] || p.sku || p.id || "");
    return POR_SKU[k] ? k : null;
  }
  function pacote(p) {
    var v = VK[String(p.sku)] || {};
    return {
      sku: p.sku, nome: p.nome, marca: p.marca, categoria: p.categoria,
      descricao_curta: p.descricao_curta, ficha_tecnica: p.ficha_tecnica, o_que_acompanha: p.o_que_acompanha,
      peso_e_medidas: p.peso_e_medidas, garantia: p.garantia,
      ofertas: (p.ofertas || []).map(function (o) { return { marketplace: o.marketplace, preco: o.preco, link: o.link, preco_no_pix: o.preco_no_pix, preco_cartao: o.preco_cartao }; }),
      link_ml: v.link_ml || "",
      descricao_oficial: v.descricao ? v.descricao.slice(0, 3000) : "",
      faq: (v.faq || []).slice(0, 10),
      comentarios: (v.comentarios_compradores || []).slice(0, 3)
    };
  }

  // link escrito solto pela IA (sem [texto](url)) vira link clicável com nome da loja
  function linksSoltos(t) {
    return String(t).replace(/(^|[^(\w])(https?:\/\/[^\s<>()\]]+)/g, function (m, antes, url) {
      var fim = (url.match(/[.,;:!?]+$/) || [""])[0]; url = url.slice(0, url.length - fim.length);
      var nome = /mercadoli[vb]re/.test(url) ? "Ver no Mercado Livre" : /shopee/.test(url) ? "Ver na Shopee" :
        /magazineluiza|magalu/.test(url) ? "Ver no Magalu" : /whatsapp|wa\.me/.test(url) ? "Falar com o SAC no WhatsApp" : "Abrir link";
      return antes + "[" + nome + "](" + url + ")" + fim;
    });
  }

  /* ---------- conversa ---------- */
  var HIST = [];
  CONFIG_AGENTE.webhook = WORKER_URL;
  // Fase de teste: o marketplace preferido vale só durante esta conversa.
  // Não lê nem guarda nada no navegador (apaga o que versões antigas salvaram).
  AG.pref = "";
  try { localStorage.removeItem("tork_mkt_pref"); } catch (e) {}
  var st = document.getElementById("chatStatus"); if (st) st.textContent = "● online";

  // cliente escreveu o canal na conversa -> vale para o resto desta conversa
  function canalDigitado(t) {
    var q = sem(t);
    if (/mercado ?livre|\bmeli\b|\bml\b/.test(q)) return "ml";
    if (/shopee/.test(q)) return "sh";
    if (/magalu|magazine/.test(q)) return "mg";
    if (/tanto faz|qualquer|mais barato|menor preco/.test(q)) return "menor";
    return "";
  }

  window.respostaIA = async function (texto, dig) {
    var c = canalDigitado(texto); if (c) AG.pref = c;
    var anteriores = HIST.filter(function (h) { return h.r === "C"; }).slice(-2).map(function (h) { return h.t; });
    var achados = buscarIA(anteriores.concat([texto]), 6);
    var k = skuDe(AG.produto);
    if (k && achados.indexOf(POR_SKU[k]) < 0) achados.unshift(POR_SKU[k]);
    achados = achados.slice(0, 6);

    var ac = new AbortController(); var tm = setTimeout(function () { ac.abort(); }, 40000);
    var r;
    try {
      r = await fetch(WORKER_URL, {
        method: "POST", signal: ac.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatInput: texto, sessionId: AG.sid, historico: HIST.slice(-8), produtos: achados.map(pacote),
          metadata: { produto: k, produtoNome: AG.produto && AG.produto.nome, marketplacePreferido: AG.pref || null, pagina: location.href }
        })
      });
    } finally { clearTimeout(tm); }
    if (!r.ok) throw new Error("HTTP " + r.status);
    var j = await r.json();
    if (!j.output) throw new Error("sem resposta");
    HIST.push({ r: "C", t: texto }, { r: "A", t: j.output });
    if (HIST.length > 16) HIST.splice(0, HIST.length - 16);
    if (j.sac && typeof registrarPergunta === "function") registrarPergunta(texto);
    if (typeof track === "function") track("chat_resposta_ia", { sku: k, produtos: achados.map(function (p) { return p.sku; }) });
    if (dig) dig.remove();
    addMsg(mdLinks(linksSoltos(j.output)), "bot");
  };

  console.info("[agente-ia] chat ligado à IA:", WORKER_URL, "| produtos:", TODOS.length, "| Vollekz com descrição:", Object.keys(VK).length);
})();
