/* =====================================================================
 * EFETIVO DIÁRIO — MASTERS · aplicativo (PWA) · v1.0.0
 * Login por USUÁRIO + SENHA (migração transparente), RH: Dashboard em tempo real, Efetivo Diário
 * (grupo/individual, funciona sem internet), Funcionários, Obras, Equipes, Transferências, Usuários.
 * Segurança: todas as regras e permissões são conferidas no banco (RLS + funções). A interface só esconde o que
 * o perfil não pode usar.
 * ===================================================================== */
(function () {
  'use strict';
  var CFG = window.EFETIVO_CONFIG;
  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'efetivo-masters-auth' }
  });
  var SITUACOES = [['PRESENTE', 'Presente'], ['FALTA', 'Falta'], ['ATRASADO', 'Atrasado'], ['ATESTADO', 'Atestado'],
    ['FOLGA', 'Folga'], ['FÉRIAS', 'Férias'], ['AFASTADO', 'Afastado']];
  var ROTULO_SIT = {}; SITUACOES.forEach(function (s) { ROTULO_SIT[s[0]] = s[1]; });
  var INATIVIDADE_MIN = 30;

  var S = { usuario: null, perms: [], ambiente: 'RH', pagina: 'inicio', canal: null, timer: null, cache: {} };

  /* ---------------- utilidades ---------------- */
  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, filhos) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') e.textContent = v;
      else if (k === 'class') e.className = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'style') e.setAttribute('style', v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    });
    (filhos || []).forEach(function (f) { if (f == null || f === false) return; e.appendChild(typeof f === 'string' || typeof f === 'number' ? document.createTextNode(String(f)) : f); });
    return e;
  }
  function limpar(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function pode(p) { return S.perms.indexOf(p) >= 0; }
  function hojeISO() { var d = new Date(), z = function (n) { return String(n).padStart(2, '0'); }; return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()); }
  function dataBR(iso) { if (!iso) return ''; var p = String(iso).slice(0, 10).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function dataHoraBR(ts) { if (!ts) return '—'; var d = new Date(ts); return isNaN(d) ? '—' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); }
  function chave(t) { return String(t == null ? '' : t).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase(); }
  function novoId() { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }); }
  function toast(texto, tipo) {
    var t = $('toast'); limpar(t);
    var m = el('p', { class: 'msg ' + (tipo || 'ok'), text: texto, style: 'box-shadow:0 6px 24px rgba(0,0,0,.18)' });
    t.appendChild(m); clearTimeout(toast._t); toast._t = setTimeout(function () { limpar(t); }, 4500);
  }
  function mostrarMsg(id, texto, tipo) { var m = $(id); m.textContent = texto; m.className = 'msg ' + (tipo || 'er'); m.hidden = !texto; }
  function erroTexto(e) {
    var m = (e && (e.message || e.error_description || e.msg)) || String(e || 'Erro');
    if (/SEM_PERMISSAO/.test(m)) return 'Seu perfil não permite esta ação.';
    if (/duplicate key|unique/i.test(m)) {
      if (/funcionarios_matricula/.test(m)) return 'Já existe funcionário com essa matrícula.';
      if (/funcionarios_nome/.test(m)) return 'Já existe funcionário com esse nome.';
      if (/obras_/.test(m)) return 'Já existe uma obra com esse código ou nome.';
      if (/funcionarios_cpf/.test(m)) return 'Já existe funcionário com esse CPF.';
      if (/contratos_func_adm/.test(m)) return 'Já existe contrato para este funcionário com essa admissão.';
      return 'Registro duplicado.';
    }
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Sem conexão com o servidor. Verifique a internet.';
    return m.replace(/^(Error|Exception):\s*/, '');
  }
  function falhaRede(e) { return !navigator.onLine || /Failed to fetch|NetworkError|Load failed|fetch/i.test(String(e && (e.message || e))); }
  async function rpc(nome, args) { var r = await sb.rpc(nome, args || {}); if (r.error) throw r.error; return r.data; }
  async function consulta(q) { var r = await q; if (r.error) throw r.error; return r.data; }
  function guardar(k, v) { try { localStorage.setItem('efetivo-' + k, JSON.stringify(v)); } catch (e) { /* sem armazenamento */ } }
  function ler(k) { try { return JSON.parse(localStorage.getItem('efetivo-' + k) || 'null'); } catch (e) { return null; } }
  function selecao(opcoes, valor, attrs) {
    var s = el('select', attrs || {});
    opcoes.forEach(function (o) { var op = el('option', { value: o[0], text: o[1] }); if (String(o[0]) === String(valor == null ? '' : valor)) op.selected = true; s.appendChild(op); });
    return s;
  }

  /* ---------------- fila offline (IndexedDB) ---------------- */
  var IDB = null;
  function abrirIDB() {
    if (IDB) return Promise.resolve(IDB);
    return new Promise(function (ok, falha) {
      try {
        var r = indexedDB.open('efetivo-masters', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('fila', { keyPath: 'id' }); };
        r.onsuccess = function () { IDB = r.result; ok(IDB); };
        r.onerror = function () { falha(r.error); };
      } catch (e) { falha(e); }
    });
  }
  function filaOp(modo, fn) {
    return abrirIDB().then(function (db) {
      return new Promise(function (ok, falha) {
        var tx = db.transaction('fila', modo), st = tx.objectStore('fila'), res;
        var req = fn(st); if (req) req.onsuccess = function () { res = req.result; };
        tx.oncomplete = function () { ok(res); }; tx.onerror = function () { falha(tx.error); };
      });
    });
  }
  function filaListar() { return filaOp('readonly', function (st) { return st.getAll(); }).then(function (l) { return (l || []).filter(function (x) { return S.usuario && x.dono === S.usuario.auth_id; }); }); }
  function filaGuardar(item) { return filaOp('readwrite', function (st) { return st.put(item); }); }
  function filaRemover(id) { return filaOp('readwrite', function (st) { return st.delete(id); }); }
  async function atualizarSeloFila() {
    var l = []; try { l = await filaListar(); } catch (e) { /* sem IndexedDB */ }
    var s = $('filaSelo'), erros = l.filter(function (x) { return x.erro; }).length;
    s.hidden = !l.length;
    s.className = 'selo ' + (erros ? 'er' : 'av');
    s.textContent = erros ? (erros + ' com problema') : (l.length + ' não sincronizado(s)');
    return l;
  }
  var sincronizando = false;
  async function sincronizarFila() {
    if (sincronizando || !navigator.onLine || !S.usuario) return;
    sincronizando = true;
    try {
      var l = await filaListar(), enviados = 0;
      for (var i = 0; i < l.length; i++) {
        var it = l[i]; if (it.erro) continue;
        try {
          await rpc('salvar_chamada', { p_obra: it.obra_id, p_data: it.data, p_itens: it.itens, p_substituir: it.substituir,
            p_lote: it.lote, p_origem: 'offline', p_versao: CFG.versao });
          await filaRemover(it.id); enviados++;
        } catch (e) {
          if (falhaRede(e)) break;
          it.erro = erroTexto(e); await filaGuardar(it);
        }
      }
      if (enviados) toast(enviados + ' apontamento(s) feito(s) sem internet foram enviados.', 'ok');
    } catch (e) { /* tenta depois */ }
    sincronizando = false;
    atualizarSeloFila();
  }

  /* ---------------- conexão ---------------- */
  function atualizarConexao() {
    var c = $('conexao'); var on = navigator.onLine;
    c.className = 'selo ' + (on ? 'ok' : 'av'); c.textContent = on ? '● Online' : '● Sem internet';
    if (on) sincronizarFila();
  }
  window.addEventListener('online', atualizarConexao);
  window.addEventListener('offline', atualizarConexao);

  /* ---------------- acesso ---------------- */
  function emailTecnico(login) { return login + '@' + CFG.dominioLogin; }
  function validarLogin(u) { var v = String(u || '').trim().toLowerCase(); return /^[a-z0-9._-]{4,30}$/.test(v) ? v : null; }
  async function chamarConta(corpo) {
    var r = await fetch(CFG.supabaseUrl + '/functions/v1/conta', {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey }, body: JSON.stringify(corpo)
    });
    var j = {}; try { j = await r.json(); } catch (e) { j = { ok: false, mensagem: 'Resposta inválida do servidor.' }; }
    j.http = r.status; return j;
  }
  /* ---------------- rotas diretas: #sesmt, #sesmt/<página>, #rh/<página> (e ?modulo=sesmt) ---------------- */
  function rotaAlvo() {
    var h = (location.hash || '').replace(/^#\/?/, '').toLowerCase(), q = (location.search || '').toLowerCase(), partes = h.split('/');
    if (partes[0] === 'sesmt') return { amb: 'SESMT', pg: partes[1] || '' };
    if (partes[0] === 'rh') return { amb: 'RH', pg: partes[1] || '' };
    if (/[?&]modulo=sesmt/.test(q)) return { amb: 'SESMT', pg: '' };
    if (/[?&]modulo=rh/.test(q)) return { amb: 'RH', pg: '' };
    return { amb: null, pg: partes[0] || '' };
  }
  // Acesso aos módulos vem do banco (minhas_permissoes já aplica a porta do módulo): 'rh.acessar' e 'sesmt.ver'
  function temSESMT() { return !!S.usuario && pode('sesmt.ver'); }
  function temRH() { return !!S.usuario && pode('rh.acessar'); }
  function semAutorizacao(amb) {
    $('acesso').hidden = true; $('app').hidden = true; $('ambientes').hidden = true; $('negado').hidden = false;
    $('negMod').textContent = amb === 'SESMT' ? 'SESMT — Segurança do trabalho' : 'RH';
    $('negUsuario').textContent = S.usuario ? S.usuario.nome + ' · ' + S.usuario.perfilNome : '';
    $('negRH').hidden = amb === 'RH' || !temRH();
    $('negSESMT').hidden = amb === 'SESMT' || !temSESMT();
  }
  $('negRH').onclick = function () { try { history.replaceState(null, '', location.pathname + '#rh'); } catch (e) { /* ignora */ } entrarNoApp('RH'); };
  $('negSESMT').onclick = function () { try { history.replaceState(null, '', location.pathname + '#sesmt'); } catch (e) { /* ignora */ } entrarNoApp('SESMT'); };
  window.addEventListener('hashchange', function () {
    if (!S.usuario) { pintarModuloLogin(); return; }
    var a = rotaAlvo(); if (a.amb && a.amb !== S.ambiente) entrarNoApp(a.amb);
  });
  function pintarModuloLogin() { var a = rotaAlvo(); $('lgModulo').hidden = a.amb !== 'SESMT'; }
  function telaAcesso(qual, msg) {
    $('app').hidden = true; $('ambientes').hidden = true; $('negado').hidden = true; $('acesso').hidden = false; pintarModuloLogin();
    $('fLogin').hidden = qual !== 'login'; $('fPrimeiro').hidden = qual !== 'primeiro'; $('fRecuperar').hidden = qual !== 'recuperar';
    $('lkLogin').hidden = qual === 'login'; $('lkPrimeiro').hidden = qual === 'primeiro'; $('lkRecuperar').hidden = qual === 'recuperar';
    if (qual === 'login') { mostrarMsg('lgMsg', msg || '', 'er'); setTimeout(function () { $('lgUsuario').focus(); }, 50); }
  }
  document.querySelectorAll('[data-ver]').forEach(function (b) {
    b.addEventListener('click', function () { var i = $(b.getAttribute('data-ver')); var v = i.type === 'password'; i.type = v ? 'text' : 'password'; b.textContent = v ? 'Ocultar' : 'Mostrar'; });
  });
  $('lkLogin').onclick = function () { telaAcesso('login'); };
  $('lkPrimeiro').onclick = function () { $('paUsuario').value = $('lgUsuario').value.trim(); telaAcesso('primeiro'); };
  $('lkRecuperar').onclick = function () { $('reUsuario').value = $('lgUsuario').value.trim(); telaAcesso('recuperar'); };

  $('fLogin').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var login = validarLogin($('lgUsuario').value), senha = $('lgSenha').value, b = $('lgBtn');
    if (!login || !senha) { mostrarMsg('lgMsg', 'Informe o nome de usuário e a senha.'); return; }
    if (!navigator.onLine) { mostrarMsg('lgMsg', 'Sem internet. Para entrar pela primeira vez é preciso estar conectado.', 'av'); return; }
    b.disabled = true; mostrarMsg('lgMsg', 'Verificando…', 'av');
    try {
      var r = await sb.auth.signInWithPassword({ email: emailTecnico(login), password: senha });
      if (r.error) {
        if (/rate limit|too many/i.test(r.error.message)) throw new Error('Muitas tentativas. Aguarde alguns minutos e tente de novo.');
        // Conta ainda não migrada (ou senha errada): o servidor confere a senha do sistema anterior.
        var m = await chamarConta({ acao: 'migrar', usuario: login, senha: senha });
        if (!m.ok) throw new Error(m.mensagem || 'Usuário ou senha incorretos, ou acesso desativado.');
        r = await sb.auth.signInWithPassword({ email: emailTecnico(login), password: senha });
        if (r.error) throw new Error('Não foi possível concluir o acesso. Tente novamente.');
      }
      $('lgSenha').value = '';
      await aposLogin(true);
    } catch (e) {
      $('lgSenha').value = '';
      mostrarMsg('lgMsg', erroTexto(e), 'er');
    } finally { b.disabled = false; }
  });

  $('fPrimeiro').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var u = validarLogin($('paUsuario').value), s = $('paSenha').value, c = $('paConf').value;
    if (!u) { mostrarMsg('paMsg', 'Informe um nome de usuário válido.'); return; }
    mostrarMsg('paMsg', 'Criando sua senha…', 'av');
    try {
      var r = await chamarConta({ acao: 'primeiro_acesso', usuario: u, senha: s, confirmacao: c });
      if (!r.ok) throw new Error(r.mensagem);
      $('paSenha').value = ''; $('paConf').value = '';
      $('lgUsuario').value = u; telaAcesso('login'); mostrarMsg('lgMsg', r.mensagem, 'ok');
    } catch (e) { mostrarMsg('paMsg', erroTexto(e)); }
  });

  $('fRecuperar').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var u = validarLogin($('reUsuario').value);
    if (!u) { mostrarMsg('reMsg', 'Informe um nome de usuário válido.'); return; }
    mostrarMsg('reMsg', 'Redefinindo…', 'av');
    try {
      var r = await chamarConta({ acao: 'recuperar', usuario: u, codigo: $('reCodigo').value.trim(), senha: $('reSenha').value, confirmacao: $('reConf').value });
      if (!r.ok) throw new Error(r.mensagem);
      ['reCodigo', 'reSenha', 'reConf'].forEach(function (i) { $(i).value = ''; });
      $('lgUsuario').value = u; telaAcesso('login'); mostrarMsg('lgMsg', r.mensagem, 'ok');
    } catch (e) { mostrarMsg('reMsg', erroTexto(e)); }
  });

  async function aposLogin(registrar) {
    var perfil;
    if (registrar) {
      perfil = await rpc('registrar_acesso');
      if (!perfil || !perfil.ok) {
        await sb.auth.signOut();
        throw new Error(perfil && perfil.motivo === 'desativado' ? 'Este acesso está desativado. Fale com o ADM.' : 'Conta sem cadastro no sistema. Fale com o ADM.');
      }
    }
    var sess = (await sb.auth.getSession()).data.session;
    if (!sess) throw new Error('Sessão não iniciada.');
    try {
      var u = await consulta(sb.from('usuarios').select('id,nome,usuario_login,perfil_codigo,ativo,perfis(nome)').eq('auth_id', sess.user.id).maybeSingle());
      if (!u || !u.ativo) { await sb.auth.signOut(); throw new Error('Este acesso está desativado. Fale com o ADM.'); }
      var perms = await rpc('minhas_permissoes');
      S.usuario = { id: u.id, auth_id: sess.user.id, nome: u.nome, usuario: u.usuario_login, perfil: u.perfil_codigo, perfilNome: (u.perfis && u.perfis.nome) || u.perfil_codigo };
      S.perms = (perms || []).map(function (x) { return typeof x === 'string' ? x : (x.minhas_permissoes || Object.values(x)[0]); });
      guardar('perfil', { usuario: S.usuario, perms: S.perms });
    } catch (e) {
      if (!falhaRede(e)) throw e;
      var c = ler('perfil'); // sem internet: usa o último perfil conhecido deste aparelho
      if (!c || !c.usuario || c.usuario.auth_id !== sess.user.id) throw e;
      S.usuario = c.usuario; S.perms = c.perms || [];
    }
    tocarSessao();
    var alvo = rotaAlvo();
    if (alvo.amb) { entrarNoApp(alvo.amb); return; }   // entrada direta (RH ou SESMT): só confere a permissão, nunca troca de módulo sozinho
    if (temSESMT() && temRH()) mostrarAmbientes();        // os dois: escolhe
    else if (temSESMT()) entrarNoApp('SESMT');            // só SESMT (ex.: Técnico de Segurança): direto ao painel do SESMT
    else if (temRH()) entrarNoApp('RH');
    else semAutorizacao('RH');
  }
  function mostrarAmbientes() {
    $('acesso').hidden = true; $('app').hidden = true; $('negado').hidden = true; $('ambientes').hidden = false;
    $('ambNome').textContent = S.usuario.nome; $('ambPerfil').textContent = 'Perfil ' + S.usuario.perfilNome;
  }
  $('ambRH').onclick = function () { entrarNoApp('RH'); };
  $('ambSESMT').onclick = function () { entrarNoApp('SESMT'); };
  document.querySelectorAll('#ambTroca button').forEach(function (b) { b.onclick = function () { entrarNoApp(b.getAttribute('data-amb')); }; });
  document.querySelectorAll('[data-sair]').forEach(function (b) { b.onclick = function () { sair('Você saiu do sistema.'); }; });

  async function sair(msg) {
    clearTimeout(S.timer);
    if (S.canal) { try { sb.removeChannel(S.canal); } catch (e) { /* ignora */ } S.canal = null; }
    try { await sb.auth.signOut(); } catch (e) { /* sem internet: encerra localmente */ }
    S.usuario = null; S.perms = [];
    telaAcesso('login', '');
    if (msg) mostrarMsg('lgMsg', msg, 'av');
  }
  function tocarSessao() { clearTimeout(S.timer); if (S.usuario) S.timer = setTimeout(function () { sair('Sessão encerrada por inatividade.'); }, INATIVIDADE_MIN * 60000); }
  ['click', 'keydown', 'touchstart'].forEach(function (ev) { document.addEventListener(ev, function () { if (S.usuario) tocarSessao(); }, true); });

  /* ---------------- navegação ---------------- */
  var PAGINAS_RH = [
    ['inicio', 'Painel do RH', 'dashboard.ver', pgDashboard],
    ['efetivo', 'Efetivo Diário', 'efetivo.ver', pgEfetivo],
    ['funcionarios', 'Funcionários', 'funcionarios.ver', pgFuncionarios],
    ['obras', 'Obras', 'obras.ver', pgObras],
    ['empresas', 'Empresas', 'empresas.gerir', pgEmpresas],
    ['contratos', 'Contratos de Trabalho', 'contratos.ver', pgContratos],
    ['fichas', 'Fichas de Avaliação', 'fichas.emitir', pgFichas],
    ['transferencias', 'Transferências', 'transferencias.ver', pgTransferencias],
    ['relatorios', 'Relatórios', 'relatorios.ver', pgRelatorios],
    ['usuarios', 'Usuários e acessos', 'usuarios.gerenciar', pgUsuarios],
    ['config', 'Configurações', null, pgConfig]
  ];
  var PAGINAS_SESMT = [
    ['painel', 'Painel SESMT', 'sesmt.ver', pgPainelSESMT],
    ['aso', 'ASO', 'sesmt.aso', pgASO],
    ['integracoes', 'Integrações', 'sesmt.integracao', pgIntegracoes],
    ['liberacoes', 'Liberações', 'liberacoes.ver', pgLiberacoes],
    ['config', 'Configurações', null, pgConfig]
  ];
  function paginasPermitidas() { return (S.ambiente === 'SESMT' ? (temSESMT() ? PAGINAS_SESMT : []) : (temRH() ? PAGINAS_RH : [])).filter(function (p) { return !p[2] || pode(p[2]); }); }
  function entrarNoApp(amb) {
    if ((amb === 'SESMT' && !temSESMT()) || (amb === 'RH' && !temRH())) { semAutorizacao(amb); return; }   // também protege a troca pela barra de endereço
    S.ambiente = amb;
    $('acesso').hidden = true; $('ambientes').hidden = true; $('negado').hidden = true; $('app').hidden = false;
    $('topoNome').textContent = S.usuario.nome; $('topoPerfil').textContent = S.usuario.perfilNome; $('versao').textContent = 'versão ' + CFG.versao;
    $('topoIni').textContent = String(S.usuario.nome || '?').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();
    document.body.classList.toggle('sesmt', amb === 'SESMT'); $('migArea').textContent = amb === 'SESMT' ? 'SESMT · Segurança do trabalho' : 'RH · Recursos humanos';
    document.querySelectorAll('#ambTroca button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-amb') === amb ? 'true' : 'false'); });
    $('ambTroca').hidden = !(temRH() && temSESMT());
    atualizarConexao(); atualizarSeloFila(); ligarTempoReal();
    var p = paginasPermitidas(); montarMenu(p);
    if (amb === 'SESMT' && p.length <= 1) return pgSESMT();
    atualizarPendencias();
    var ra = rotaAlvo(), alvo = S.alvoPg || ((!ra.amb || ra.amb === amb) ? ra.pg : ''); S.alvoPg = null;
    irPara(p.some(function (x) { return x[0] === alvo; }) ? alvo : (p[0] ? p[0][0] : 'config'));
  }
  var ICO = {
    inicio: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    efetivo: '<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2v4M16 2v4M4 10h16M8 15l2 2 4-4"/>',
    transferencias: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
    funcionarios: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.6c1.6.8 2.6 2.6 3 5.4"/>',
    obras: '<path d="M3 21h18M5 21V9l7-5 7 5v12M10 21v-5h4v5"/>',
    empresas: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M8 7h2M14 7h2M8 11h2M14 11h2M8 15h2M14 15h2"/>',
    contratos: '<path d="M6 2h9l4 4v16H6zM14 2v5h5M9 13h7M9 17h5"/>',
    fichas: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v3h6V3M9 12l2 2 4-4"/>',
    relatorios: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    usuarios: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
    config: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
    aso: '<path d="M12 21s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.6-7 10-7 10z"/>',
    liberacoes: '<path d="M4 4h12l4 4v12H4z"/><path d="M8 12l2.5 2.5L16 9"/>',
    painel: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    integracoes: '<path d="M12 3l8 4v5c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V7z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>'
  };
  var GRUPO = { inicio: 'Operação', efetivo: 'Operação', transferencias: 'Operação', funcionarios: 'Cadastros', obras: 'Cadastros', empresas: 'Cadastros',
    contratos: 'Recursos humanos', fichas: 'Recursos humanos', relatorios: 'Recursos humanos', usuarios: 'Sistema', config: 'Sistema', aso: 'Saúde e segurança', integracoes: 'Saúde e segurança', liberacoes: 'Saúde e segurança', painel: 'Acompanhamento' };
  var ORDEM_GRUPOS = ['Acompanhamento', 'Operação', 'Cadastros', 'Recursos humanos', 'Saúde e segurança', 'Sistema'];
  function icone(id, tam) { var sp = document.createElement('span'); sp.style.display = 'inline-flex'; sp.setAttribute('aria-hidden', 'true');
    sp.innerHTML = '<svg width="' + (tam || 18) + '" height="' + (tam || 18) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (ICO[id] || ICO.inicio) + '</svg>'; return sp; }
  function montarMenu(paginas) {
    var m = limpar($('menu')), ult = null;
    var ordem = paginas.map(function (p, i) { return [p, i]; }).sort(function (a, b) { return (ORDEM_GRUPOS.indexOf(GRUPO[a[0][0]] || 'Sistema') - ORDEM_GRUPOS.indexOf(GRUPO[b[0][0]] || 'Sistema')) || (a[1] - b[1]); }).map(function (x) { return x[0]; });
    ordem.forEach(function (p) {
      var g = GRUPO[p[0]] || 'Sistema';
      if (g !== ult) { m.appendChild(el('div', { class: 'grp', text: g })); ult = g; }
      m.appendChild(el('button', { type: 'button', 'data-p': p[0], onclick: function () { irPara(p[0]); } }, [icone(p[0]), el('span', { text: p[1] }), el('span', { class: 'bdg', hidden: true })]));
    });
    pintarBadges();
  }
  function abrirMenu(a) { $('lateral').classList.toggle('aberto', a); $('veu').classList.toggle('aberto', a); $('menuBtn').setAttribute('aria-expanded', a ? 'true' : 'false'); }
  function irPara(id) {
    var p = paginasPermitidas().filter(function (x) { return x[0] === id; })[0] || paginasPermitidas()[0];
    S.pagina = p[0];
    document.querySelectorAll('#menu button').forEach(function (b) { if (b.getAttribute('data-p') === p[0]) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    abrirMenu(false); $('migPagina').textContent = p[1]; $('painelNot').hidden = true;
    try { history.replaceState(null, '', location.pathname + location.search + '#' + (S.ambiente === 'SESMT' ? 'sesmt/' : 'rh/') + p[0]); } catch (e) { /* ignora */ }
    document.title = p[1] + ' — Efetivo Diário Masters';
    var c = limpar($('conteudo'));
    c.appendChild(el('p', { class: 'nota', text: 'Carregando…' }));
    Promise.resolve(p[3](c)).catch(function (e) { limpar(c); c.appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); });
    window.scrollTo(0, 0);
  }
  $('menuBtn').onclick = function () { abrirMenu(!$('lateral').classList.contains('aberto')); };
  $('veu').onclick = function () { abrirMenu(false); };
  /* ---------------- tema: claro (padrão), escuro, automático ---------------- */
  var TEMAS = ['claro', 'escuro', 'auto'], ROT_TEMA = { claro: 'Tema claro', escuro: 'Tema escuro', auto: 'Tema automático (do aparelho)' };
  function aplicarTema(t) { document.documentElement.setAttribute('data-tema', t); try { localStorage.setItem('efetivo-tema', t); } catch (e) { /* ignora */ } $('temaBtn').setAttribute('aria-label', ROT_TEMA[t] + ' — tocar para trocar'); $('temaBtn').title = ROT_TEMA[t]; }
  $('temaBtn').onclick = function () { var at = document.documentElement.getAttribute('data-tema') || 'claro'; var nv = TEMAS[(TEMAS.indexOf(at) + 1) % 3]; aplicarTema(nv); toast(ROT_TEMA[nv] + '.', 'ok'); };
  aplicarTema(document.documentElement.getAttribute('data-tema') || 'claro');
  /* ---------------- pendências (sino e números no menu), respeitando permissões ---------------- */
  S.pend = [];
  async function atualizarPendencias() {
    if (!S.usuario) return;
    var l = [];
    try {
      if (pode('contratos.ver')) {
        var cs = await consulta(sb.from('contratos_situacao').select('alerta').eq('atual', true));
        var venc = cs.filter(function (x) { return x.alerta === 'VENCIDO_SEM_DECISAO'; }).length, dec = cs.filter(function (x) { return x.alerta === 'DECISAO_PENDENTE' || x.alerta === 'VENCE_EM_BREVE'; }).length;
        if (venc) l.push({ n: venc, t: 'Contratos vencidos sem decisão', tipo: 'er', amb: 'RH', pg: 'contratos', badge: 'contratos', ir: function () { S.ctGrupo = '1'; } });
        if (dec) l.push({ n: dec, t: 'Contratos aguardando decisão ou vencendo', tipo: 'av', amb: 'RH', pg: 'contratos', ir: function () { S.ctGrupo = '2'; } });
      }
      if (pode('sesmt.aso')) {
        var as = await rpc('aso_situacoes'), base = S.cache.base, ativos = {};
        if (base) base.funcionarios.forEach(function (f) { if (f.situacao === 'ativo') ativos[f.id] = 1; });
        var av = as.filter(function (x) { return (!base || ativos[x.funcionario_id]) && x.status === 'VENCIDO'; }).length, ap = as.filter(function (x) { return (!base || ativos[x.funcionario_id]) && (x.status === 'VENCENDO' || x.status === 'PENDENTE'); }).length;
        if (av) l.push({ n: av, t: 'ASOs vencidos', tipo: 'er', amb: 'SESMT', pg: 'aso', badge: 'aso', ir: function () { S.asoFiltro = 'VENCIDO'; } });
        if (ap) l.push({ n: ap, t: 'ASOs vencendo ou pendentes de atualização', tipo: 'av', amb: 'SESMT', pg: 'aso', ir: function () { S.asoFiltro = 'VENCENDO'; } });
      }
      if (pode('sesmt.integracao')) {
        var mz = await rpc('integracao_matriz', { p_funcionario: null });
        var sem = mz.filter(function (x) { return x.status === 'SEM_INTEGRACAO' || x.status === 'VENCIDA'; }).length, agu = mz.filter(function (x) { return x.status === 'AGUARDANDO_REALIZACAO' || x.status === 'AGUARDANDO_DOCUMENTACAO' || x.status === 'VENCENDO'; }).length;
        if (sem) l.push({ n: sem, t: 'Integrações faltando ou vencidas por obra', tipo: 'er', amb: 'SESMT', pg: 'integracoes', badge: 'integracoes', ir: function () { S.intFiltro = 'PENDENTE'; } });
        if (agu) l.push({ n: agu, t: 'Integrações aguardando realização, documento ou vencendo', tipo: 'av', amb: 'SESMT', pg: 'integracoes', ir: function () { S.intFiltro = 'AGUARDANDO'; } });
      }
      if (pode('empresas.gerir') && S.cache.base) {
        var se = S.cache.base.funcionarios.filter(function (f) { return f.situacao === 'ativo' && !f.empresa_id; }).length;
        if (se) l.push({ n: se, t: 'Funcionários ativos sem empresa de vínculo', tipo: 'ne', amb: 'RH', pg: 'funcionarios' });
      }
    } catch (e) { return; }
    S.pend = l; pintarBadges(); if (S.pintarPendDash) S.pintarPendDash();
  }
  function pintarBadges() {
    document.querySelectorAll('#menu .bdg').forEach(function (b) { b.hidden = true; });
    (S.pend || []).forEach(function (p) { if (!p.badge) return; var b = document.querySelector('#menu button[data-p="' + p.badge + '"] .bdg'); if (b && S.ambiente === p.amb) { b.hidden = false; b.textContent = p.n > 99 ? '99+' : String(p.n); } });
    var tot = (S.pend || []).filter(function (p) { return p.tipo !== 'ne'; }).reduce(function (a, p) { return a + p.n; }, 0), q = $('notQt');
    q.hidden = !tot; q.textContent = tot > 99 ? '99+' : String(tot);
    $('notBtn').setAttribute('aria-label', tot ? tot + ' pendências' : 'Pendências');
  }
  function irPendencia(p) { $('painelNot').hidden = true; if (p.ir) p.ir(); if (S.ambiente !== p.amb) { S.alvoPg = p.pg; entrarNoApp(p.amb); } else irPara(p.pg); }
  function abrirPendencias() {
    var pn = $('painelNot');
    if (!pn.hidden) { pn.hidden = true; $('notBtn').setAttribute('aria-expanded', 'false'); return; }
    limpar(pn); pn.hidden = false; $('notBtn').setAttribute('aria-expanded', 'true');
    pn.appendChild(el('h3', { text: 'Pendências' }));
    if (!S.pend.length) pn.appendChild(el('p', { class: 'nota', style: 'padding:6px 10px 12px', text: 'Nada pendente no momento.' }));
    S.pend.forEach(function (p) {
      pn.appendChild(el('button', { type: 'button', class: 'it', onclick: function () { irPendencia(p); } },
        [el('span', { class: 'n', text: String(p.n), style: 'color:var(--' + p.tipo + ')' }), el('span', {}, [el('b', { text: p.t, style: 'font-weight:600;display:block' }), el('small', { class: 'nota', text: (p.amb === 'SESMT' ? 'SESMT' : 'RH') + ' · abrir' })])]));
    });
  }
  $('notBtn').onclick = abrirPendencias;
  document.addEventListener('click', function (e) { var pn = $('painelNot'); if (!pn.hidden && !pn.contains(e.target) && !$('notBtn').contains(e.target)) { pn.hidden = true; $('notBtn').setAttribute('aria-expanded', 'false'); } });

  /* ---------------- tempo real ---------------- */
  var recarregarAgendado = null;
  function ligarTempoReal() {
    if (S.canal) return;
    S.canal = sb.channel('efetivo-mudancas')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'registros_diarios' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'funcionarios' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'obras' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transferencias' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fichas_avaliacao' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contratos_trabalho' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'asos' }, aoMudar)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'integracoes' }, aoMudar)
      .subscribe(function (status) { S.aoVivo = status === 'SUBSCRIBED'; var a = $('aoVivo'); if (a) pintarAoVivo(a); });
  }
  function aoMudar() {
    clearTimeout(recarregarAgendado);
    recarregarAgendado = setTimeout(function () {
      atualizarPendencias();
      if (S.pagina === 'inicio' && S.recarregarDashboard) S.recarregarDashboard(true);
      if (S.pagina === 'transferencias' && S.recarregarTransf) S.recarregarTransf();
      if (S.pagina === 'fichas' && S.recarregarFichas) S.recarregarFichas();
      if (S.pagina === 'contratos' && S.recarregarContratos) S.recarregarContratos();
      if (S.pagina === 'aso' && S.recarregarASO) S.recarregarASO();
      if (S.pagina === 'integracoes' && S.recarregarInt) S.recarregarInt();
    }, 600);
  }
  function pintarAoVivo(a) {
    a.className = 'ao-vivo' + (S.aoVivo ? '' : ' off');
    a.textContent = S.aoVivo ? '● Atualizando em tempo real' + (S.ultimaAtualizacao ? ' · atualizado às ' + S.ultimaAtualizacao : '') : '● Conectando à atualização automática…';
  }

  /* ---------------- dados comuns ---------------- */
  async function carregarBase(forcar) {
    if (!forcar && S.cache.base && Date.now() - S.cache.base.em < 30000) return S.cache.base;
    try {
      var r = await Promise.all([
        consulta(sb.from('funcionarios').select('id,matricula,nome,funcao_texto,profissao_id,admissao,situacao,pendencias,cpf,rg,rg_orgao,rg_uf,empresa_id,obra_prevista_id,desligado_em,desligamento_motivo,desligamento_registrado_por_nome,desligamento_registrado_em').order('nome')),
        consulta(sb.from('empresas').select('id,razao_social,nome_fantasia,cnpj,ativa').order('razao_social')),
        consulta(sb.from('obras').select('id,codigo,nome,responsavel,situacao,cliente').order('nome')),
        consulta(sb.from('equipes').select('id,nome,obra_id,situacao').order('nome'))
      ]);
      S.cache.base = { funcionarios: r[0], empresas: r[1], obras: r[2], equipes: r[3], em: Date.now() };
      guardar('base', S.cache.base);
    } catch (e) {
      if (!falhaRede(e)) throw e;
      var c = ler('base'); if (!c) throw new Error('Sem internet e sem dados guardados neste aparelho. Conecte-se uma vez para carregar.');
      S.cache.base = c; S.cache.base.offline = true;
    }
    return S.cache.base;
  }
  function nomeObra(o) { return o ? ((o.codigo ? o.codigo + ' — ' : '') + o.nome) : 'Obra não identificada'; }

  /* ================= PÁGINA: DASHBOARD ================= */
  async function pgDashboard(c) {
    var dataI = el('input', { type: 'date', value: S.dashData || hojeISO() });
    var obraS = el('select', {});
    var aoVivo = el('p', { id: 'aoVivo', class: 'ao-vivo' }); pintarAoVivo(aoVivo);
    var kpis = el('div', { class: 'kpis' }), tabela = el('div', { class: 'tw' }), barras = el('div'), sits = el('div', { class: 'acoes' });
    limpar(c);
    var pendBox = el('div', { style: 'display:grid;gap:10px' }), rap = el('div', { class: 'rapidos' });
    c.appendChild(el('div', { class: 'cab' }, [
      el('div', {}, [el('h1', { class: 'tit', text: 'Painel do RH' }), el('p', { class: 'nota', style: 'font-size:15px;margin-top:4px', text: 'Efetivo, contratos e cadastros em tempo real.' }), aoVivo]),
      el('div', { class: 'filtros', style: 'padding:10px' }, [el('label', {}, ['Data', dataI]), el('label', {}, ['Obra', obraS])])
    ]));
    [['efetivo', 'Lançar efetivo', 'efetivo.lancar', 'efetivo'], ['funcionarios', 'Funcionários', 'funcionarios.ver', 'funcionarios'], ['contratos', 'Contratos de trabalho', 'contratos.ver', 'contratos'],
     ['fichas', 'Emitir ficha de avaliação', 'fichas.emitir', 'fichas'], ['relatorios', 'Exportar relatório', 'relatorios.exportar', 'relatorios']].forEach(function (q) {
      if (pode(q[2])) rap.appendChild(el('button', { type: 'button', class: 'rapido', onclick: function () { irPara(q[3]); } }, [icone(q[0], 22), el('span', { text: q[1] })]));
    });
    if (pode('sesmt.aso')) rap.appendChild(el('button', { type: 'button', class: 'rapido', onclick: function () { S.alvoPg = 'aso'; entrarNoApp('SESMT'); } }, [icone('aso', 22), el('span', { text: 'ASO (SESMT)' })]));
    c.appendChild(kpis);
    var secPend = el('section', { class: 'card', style: 'display:grid;gap:12px' }, [el('h2', { text: 'Pendências prioritárias' }), pendBox]);
    c.appendChild(el('div', { class: 'duas' }, [secPend, el('section', { class: 'card', style: 'display:grid;gap:12px;align-content:start' }, [el('h2', { text: 'Acesso rápido' }), rap])]));
    S.pintarPendDash = function () {
      if (!document.body.contains(pendBox)) { S.pintarPendDash = null; return; }
      limpar(pendBox);
      if (!S.pend.length) { pendBox.appendChild(el('p', { class: 'msg ok', text: 'Nenhuma pendência para o seu acesso.' })); return; }
      S.pend.forEach(function (p) { pendBox.appendChild(el('button', { type: 'button', class: 'pend ' + p.tipo, onclick: function () { irPendencia(p); } }, [el('b', { text: String(p.n) }), el('span', { text: p.t + (p.amb === 'SESMT' ? ' (SESMT)' : '') })])); });
    };
    S.pintarPendDash();
    c.appendChild(el('div', { class: 'duas' }, [
      el('section', { class: 'card' }, [el('h2', { text: 'Efetivo por obra', style: 'margin-bottom:10px' }), tabela]),
      el('section', { class: 'card' }, [el('h2', { text: 'Presentes por obra', style: 'margin-bottom:10px' }), barras,
        el('h2', { text: 'Distribuição por situação', style: 'margin:14px 0 10px' }), sits])
    ]));

    async function carregar(silencioso) {
      S.dashData = dataI.value || hojeISO();
      var base = await carregarBase(!silencioso ? false : true);
      if (!obraS.options.length) {
        obraS.appendChild(el('option', { value: '', text: 'Todas as obras' }));
        base.obras.filter(function (o) { return o.situacao === 'ativa'; }).forEach(function (o) { obraS.appendChild(el('option', { value: o.id, text: nomeObra(o) })); });
      }
      var regs = await consulta(sb.from('registros_diarios').select('funcionario_id,status,obra_id').eq('data', S.dashData).is('excluido_em', null));
      // mesma regra do sistema atual: só funcionários ativos; 1 registro por funcionário/dia
      var ativos = {}, mapaO = {}; base.funcionarios.forEach(function (f) { if (f.situacao === 'ativo' || (f.desligado_em && f.desligado_em >= S.dashData)) ativos[f.id] = 1; });   // desligado conta até o dia do desligamento
      base.obras.forEach(function (o) { mapaO[o.id] = o; });
      var porF = {}; regs.forEach(function (r) { if (!ativos[r.funcionario_id]) return; if (obraS.value && r.obra_id !== obraS.value) return; porF[r.funcionario_id] = r; });
      var lista = Object.keys(porF).map(function (k) { return porF[k]; });
      var pres = 0, falt = 0, atr = 0, porObra = {}, porSit = {}, obrasEf = {};
      lista.forEach(function (r) {
        if (r.status === 'PRESENTE') pres++; else if (r.status === 'FALTA') falt++;
        if (r.status === 'ATRASADO') atr++;
        porSit[r.status] = (porSit[r.status] || 0) + 1;
        var k = r.obra_id || '-'; porObra[k] = porObra[k] || { obra: mapaO[r.obra_id], total: 0, pres: 0, falt: 0 };
        porObra[k].total++; if (r.status === 'PRESENTE' || r.status === 'ATRASADO') porObra[k].pres++; if (r.status === 'FALTA') porObra[k].falt++;
        if ((r.status === 'PRESENTE' || r.status === 'ATRASADO') && mapaO[r.obra_id]) obrasEf[r.obra_id] = 1;
      });
      limpar(kpis);
      [['Funcionários ativos', Object.keys(ativos).length, lista.length + ' com registro no dia', ''],
       ['Presentes', pres, 'atrasados: ' + atr + ' (contam como efetivo)', 'color:var(--azul)'],
       ['Faltas', falt, 'no dia', 'color:var(--er)'],
       ['Outras situações', lista.length - pres - falt, 'atrasado, atestado, folga, férias, afastado', ''],
       ['Obras com efetivo', Object.keys(obrasEf).length, 'de ' + base.obras.length + ' obras cadastradas', '']
      ].forEach(function (k) { kpis.appendChild(el('div', { class: 'card kpi' }, [el('small', { text: k[0] }), el('b', { text: k[1], style: k[3] }), el('small', { text: k[2], style: 'font-weight:400' })])); });
      if (S.pintarPendDash) S.pintarPendDash();

      var linhas = Object.keys(porObra).map(function (k) { return porObra[k]; }).sort(function (a, b) { return b.total - a.total; });
      limpar(tabela); limpar(barras); limpar(sits);
      if (!linhas.length) { tabela.appendChild(el('p', { class: 'nota', text: 'Nenhum registro para esta data e filtro.' })); }
      else {
        var tb = el('tbody');
        linhas.forEach(function (l) { tb.appendChild(el('tr', {}, [el('td', { text: nomeObra(l.obra) }), el('td', { text: (l.obra && l.obra.responsavel) || '' }), el('td', { class: 'num', text: l.pres, style: 'font-weight:700' }), el('td', { class: 'num', text: l.falt }), el('td', { class: 'num', text: l.total })])); });
        tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', { text: 'Obra' }), el('th', { text: 'Responsável' }), el('th', { class: 'num', text: 'Presentes' }), el('th', { class: 'num', text: 'Faltas' }), el('th', { class: 'num', text: 'Registros' })])]), tb]));
        var max = Math.max.apply(null, linhas.map(function (l) { return l.pres; }).concat([1]));
        linhas.filter(function (l) { return l.pres > 0; }).forEach(function (l) {
          barras.appendChild(el('div', { class: 'barra' }, [el('span', { text: ((l.obra && l.obra.nome) || '—') + ' · ' + l.pres }), el('i', { style: 'width:' + Math.max(2, Math.round(l.pres / max * 100)) + '%', 'aria-hidden': 'true' })]));
        });
      }
      Object.keys(porSit).forEach(function (s) { sits.appendChild(el('span', { class: 'selo ne', style: 'font-size:13px;padding:6px 12px', text: (ROTULO_SIT[s] || s) + ' ' + porSit[s] })); });
      if (!Object.keys(porSit).length) sits.appendChild(el('p', { class: 'nota', text: 'Nenhuma situação registrada nesta data.' }));
      S.ultimaAtualizacao = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); pintarAoVivo(aoVivo);
    }
    dataI.onchange = function () { carregar(); }; obraS.onchange = function () { carregar(); };
    S.recarregarDashboard = function (forcar) { carregar(forcar).catch(function () { /* mantém a tela */ }); };
    await carregar();
  }

  /* ================= PÁGINA: EFETIVO DIÁRIO ================= */
  async function pgEfetivo(c) {
    var base = await carregarBase();
    var podeLancar = pode('efetivo.lancar');
    var obras = base.obras.filter(function (o) { return o.situacao === 'ativa'; });
    var ativos = base.funcionarios.filter(function (f) { return f.situacao === 'ativo'; });
    var obraS = selecao([['', 'Selecione a obra']].concat(obras.map(function (o) { return [o.id, nomeObra(o)]; })), S.efObra || '');
    var dataI = el('input', { type: 'date', value: S.efData || hojeISO() });
    var modo = S.efModo || 'grupo';
    var bG = el('button', { type: 'button', text: 'Em grupo (chamada da obra)' }), bI = el('button', { type: 'button', text: 'Individual' });
    var area = el('div', { style: 'display:grid;gap:12px' });
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Efetivo Diário' }),
      el('div', { class: 'filtros' }, [el('label', {}, ['Obra', obraS]), el('label', {}, ['Data', dataI])])]));
    if (base.offline) c.appendChild(el('p', { class: 'msg av', text: 'Sem internet: usando os cadastros guardados neste aparelho. O que for salvo agora será enviado automaticamente quando a conexão voltar.' }));
    c.appendChild(el('div', { class: 'modo', role: 'group', 'aria-label': 'Modo de apontamento' }, [bG, bI]));
    c.appendChild(area);
    function pintarModo() { bG.setAttribute('aria-pressed', modo === 'grupo' ? 'true' : 'false'); bI.setAttribute('aria-pressed', modo === 'individual' ? 'true' : 'false'); }
    bG.onclick = function () { modo = S.efModo = 'grupo'; pintarModo(); carregar(); };
    bI.onclick = function () { modo = S.efModo = 'individual'; pintarModo(); carregar(); };
    obraS.onchange = function () { S.efObra = obraS.value; carregar(); };
    dataI.onchange = function () { S.efData = dataI.value; carregar(); };
    pintarModo();

    async function registrosDoDia() {
      try { return await consulta(sb.from('registros_diarios').select('id,funcionario_id,status,obra_id,observacao,atividade').eq('data', dataI.value).is('excluido_em', null)); }
      catch (e) { if (falhaRede(e)) return null; throw e; }
    }
    function botoesSituacao(atual, aoEscolher) {
      var box = el('div', { class: 'ops', role: 'group', 'aria-label': 'Situação' });
      SITUACOES.forEach(function (s) {
        var b = el('button', { type: 'button', text: s[1], 'aria-pressed': atual === s[0] ? 'true' : 'false' });
        b.onclick = function () { box.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); }); b.setAttribute('aria-pressed', 'true'); aoEscolher(s[0]); };
        if (!podeLancar) b.disabled = true;
        box.appendChild(b);
      });
      return box;
    }
    async function enviar(obraId, itens, substituir, lote, rotulo) {
      var pacote = { id: novoId(), dono: S.usuario.auth_id, obra_id: obraId, obra_nome: rotulo, data: dataI.value, itens: itens, substituir: substituir, lote: lote, criado_em: new Date().toISOString() };
      if (!navigator.onLine) { await filaGuardar(pacote); await atualizarSeloFila(); return { offline: true }; }
      try {
        var r = await rpc('salvar_chamada', { p_obra: obraId, p_data: dataI.value, p_itens: itens, p_substituir: substituir, p_lote: lote, p_origem: 'app', p_versao: CFG.versao });
        return r;
      } catch (e) {
        if (falhaRede(e)) { await filaGuardar(pacote); await atualizarSeloFila(); return { offline: true }; }
        throw e;
      }
    }

    async function carregar() {
      limpar(area);
      if (!obraS.value) { area.appendChild(el('p', { class: 'nota', text: 'Selecione a obra e a data.' })); return; }
      area.appendChild(el('p', { class: 'nota', text: 'Carregando…' }));
      var regs = await registrosDoDia(); limpar(area);
      if (regs === null) area.appendChild(el('p', { class: 'msg av', text: 'Sem internet: não foi possível ver o que já foi lançado nesta data. Você pode lançar; o envio acontece quando a conexão voltar.' }));
      regs = regs || [];
      var daObra = {}, outra = {}, mapaO = {};
      obras.forEach(function (o) { mapaO[o.id] = o; }); base.obras.forEach(function (o) { mapaO[o.id] = o; });
      regs.forEach(function (r) { if (r.obra_id === obraS.value) daObra[r.funcionario_id] = r; else outra[r.funcionario_id] = r; });
      if (modo === 'grupo') montarGrupo(daObra, outra, mapaO); else montarIndividual(daObra, outra, mapaO);
    }

    function montarGrupo(daObra, outra, mapaO) {
      // ativos + quem já tem registro nesta obra/data (desligado aparece só no histórico dele, para não perder o registro)
      var pessoas = base.funcionarios.filter(function (f) { return f.situacao === 'ativo' || daObra[f.id]; });
      var estado = pessoas.map(function (f) {
        var r = daObra[f.id];
        return { f: f, incluido: !!r, status: r ? r.status : '', atividade: r ? (r.atividade || '') : '', observacao: r ? (r.observacao || '') : '', bloqueio: outra[f.id] ? mapaO[outra[f.id].obra_id] : null };
      });
      var atvI = el('textarea', { rows: '2', placeholder: 'Descreva a atividade executada (texto livre)' });
      var busca = el('input', { type: 'search', placeholder: 'Pesquisar por nome ou matrícula' });
      var aplicar = el('button', { type: 'button', class: 'btn sec min', text: 'Aplicar aos marcados' });
      var todosP = el('button', { type: 'button', class: 'btn sec min', text: 'Marcar todos como Presente' });
      var lista = el('ul', { class: 'lista' });
      var contador = el('b'), salvarB = el('button', { type: 'button', class: 'btn', text: 'Salvar chamada' }), aviso = el('p', { class: 'nota', role: 'status' });
      area.appendChild(el('div', { class: 'grupoBox' }, [el('label', {}, ['Atividade executada', atvI]),
        el('div', { class: 'acoes', style: 'align-self:end' }, [aplicar, todosP])]));
      area.appendChild(busca);
      area.appendChild(lista);
      area.appendChild(el('div', { class: 'rodapeFixo' }, [el('span', {}, [contador, ' funcionário(s) na chamada']), aviso, salvarB]));
      if (!podeLancar) { salvarB.disabled = true; aplicar.disabled = true; todosP.disabled = true; aviso.textContent = 'Seu perfil pode consultar, mas não lançar.'; }
      function contar() { contador.textContent = estado.filter(function (e) { return e.incluido; }).length; }
      function pintar() {
        limpar(lista); var t = chave(busca.value);
        estado.forEach(function (e) {
          if (t && chave(e.f.nome + ' ' + (e.f.matricula || '')).indexOf(t) < 0) return;
          var li = el('li', { class: 'pessoa' + (e.incluido ? '' : ' fora') });
          var chk = el('input', { type: 'checkbox' }); chk.checked = e.incluido; chk.disabled = !podeLancar || !!e.bloqueio;
          chk.onchange = function () { e.incluido = chk.checked; if (e.incluido && !e.status) e.status = 'PRESENTE'; contar(); pintar(); };
          li.appendChild(el('label', { class: 'lin' }, [chk, el('span', { class: 'nm' }, [el('b', { text: e.f.nome }), el('small', { text: (e.f.matricula || 's/ matrícula') + ' · ' + (e.f.funcao_texto || '') + (e.f.situacao !== 'ativo' ? ' · DESLIGADO' + (e.f.desligado_em ? ' em ' + dataBR(e.f.desligado_em) : '') : '') })])]));
          if (e.bloqueio) { li.appendChild(el('p', { class: 'msg av', text: 'Já registrado em outra obra nesta data: ' + nomeObra(e.bloqueio) })); }
          else if (e.incluido) {
            li.appendChild(botoesSituacao(e.status, function (s) { e.status = s; }));
            var det = el('details', {}, [el('summary', { text: 'Atividade e observação deste funcionário', style: 'font-size:13px;color:var(--azul);cursor:pointer;min-height:32px' })]);
            var a = el('input', { value: e.atividade, placeholder: 'Atividade (se diferente do grupo)' }); a.oninput = function () { e.atividade = a.value; };
            var o = el('input', { value: e.observacao, placeholder: 'Observação (opcional)' }); o.oninput = function () { e.observacao = o.value; };
            det.appendChild(el('div', { class: 'extra' }, [a, o]));
            li.appendChild(det);
          }
          lista.appendChild(li);
        });
        contar();
      }
      busca.oninput = pintar;
      aplicar.onclick = function () { estado.forEach(function (e) { if (e.incluido) { if (atvI.value.trim()) e.atividade = atvI.value.trim(); } }); pintar(); toast('Atividade aplicada aos marcados. Cada um ainda pode ser ajustado.', 'ok'); };
      todosP.onclick = function () { estado.forEach(function (e) { if (!e.bloqueio) { e.incluido = true; e.status = e.status || 'PRESENTE'; } }); pintar(); };
      salvarB.onclick = async function () {
        var sel = estado.filter(function (e) { return e.incluido; });
        if (sel.some(function (e) { return !e.status; })) { toast('Selecione a situação de todos os funcionários incluídos.', 'er'); return; }
        var removidos = estado.filter(function (e) { return !e.incluido && daObra[e.f.id]; }).length;
        if (!confirm('Salvar a chamada de ' + sel.length + ' funcionário(s) em ' + obraS.options[obraS.selectedIndex].text + ' — ' + dataBR(dataI.value) + '?' +
          (removidos ? '\n\n' + removidos + ' funcionário(s) desmarcado(s) terão o registro desta obra/data marcado como excluído (o histórico é preservado).' : ''))) return;
        salvarB.disabled = true; aviso.textContent = 'Salvando…';
        var itens = sel.map(function (e) { return { funcionario_id: e.f.id, status: e.status, observacao: e.observacao || '', atividade: e.atividade || atvI.value.trim(), client_uuid: novoId(), registrado_em: new Date().toISOString() }; });
        var lote = atvI.value.trim() ? { atividade: atvI.value.trim(), client_uuid: novoId() } : null;
        try {
          var r = await enviar(obraS.value, itens, true, lote, obraS.options[obraS.selectedIndex].text);
          if (r.offline) { aviso.textContent = 'Sem internet: chamada guardada neste aparelho e marcada como NÃO SINCRONIZADA. Será enviada sozinha.'; toast('Guardado no aparelho. Será enviado quando a internet voltar.', 'av'); }
          else { aviso.textContent = r.mensagem + ' Novos: ' + r.novos + ' · alterados: ' + r.alterados + ' · excluídos: ' + r.excluidos + '.'; toast(r.mensagem, 'ok'); await carregar(); }
        } catch (e) { aviso.textContent = ''; toast(erroTexto(e), 'er'); }
        finally { salvarB.disabled = !podeLancar; }
      };
      pintar();
    }

    function montarIndividual(daObra, outra, mapaO) {
      var funcS = selecao([['', 'Selecione o funcionário']].concat(ativos.map(function (f) { return [f.id, f.nome + (f.matricula ? ' (' + f.matricula + ')' : '')]; })), '');
      var info = el('div'), status = '';
      var atv = el('textarea', { rows: '2', placeholder: 'Atividade executada (texto livre)' });
      var obs = el('input', { placeholder: 'Observação (opcional)' });
      var sitBox = el('div');
      var salvarB = el('button', { type: 'button', class: 'btn', text: 'Salvar apontamento' });
      area.appendChild(el('div', { class: 'card', style: 'display:grid;gap:12px' }, [el('label', {}, ['Funcionário', funcS]), info,
        el('div', {}, [el('p', { class: 'nota', text: 'Situação' }), sitBox]),
        el('div', { class: 'form' }, [el('label', {}, ['Atividade', atv]), el('label', {}, ['Observação', obs])]), salvarB]));
      salvarB.disabled = !podeLancar;
      function pintarSit() { limpar(sitBox).appendChild(botoesSituacao(status, function (s) { status = s; })); }
      funcS.onchange = function () {
        limpar(info); var id = funcS.value, r = daObra[id], o = outra[id];
        status = r ? r.status : 'PRESENTE'; atv.value = r ? (r.atividade || '') : ''; obs.value = r ? (r.observacao || '') : '';
        if (r) info.appendChild(el('p', { class: 'msg ok', text: 'Já registrado nesta obra hoje como ' + (ROTULO_SIT[r.status] || r.status) + '. Salvar altera o registro.' }));
        if (o) info.appendChild(el('p', { class: 'msg av', text: 'Já registrado em outra obra nesta data: ' + nomeObra(mapaO[o.obra_id]) + '. Corrija lá antes.' }));
        salvarB.disabled = !podeLancar || !!o || !id;
        pintarSit();
      };
      pintarSit();
      salvarB.onclick = async function () {
        if (!funcS.value) { toast('Selecione o funcionário.', 'er'); return; }
        salvarB.disabled = true;
        try {
          var r = await enviar(obraS.value, [{ funcionario_id: funcS.value, status: status, atividade: atv.value.trim(), observacao: obs.value.trim(), client_uuid: novoId(), registrado_em: new Date().toISOString() }], false, null, obraS.options[obraS.selectedIndex].text);
          if (r.offline) toast('Sem internet: apontamento guardado no aparelho e marcado como não sincronizado.', 'av');
          else { toast('Apontamento salvo.', 'ok'); await carregar(); }
        } catch (e) { toast(erroTexto(e), 'er'); }
        finally { salvarB.disabled = !podeLancar; }
      };
    }
    await carregar();
  }

  /* ================= PÁGINA: FUNCIONÁRIOS ================= */
  async function pgFuncionarios(c) {
    var base = await carregarBase(true), podeEditar = pode('funcionarios.editar'), podeDesligar = pode('funcionarios.desligar');
    var profs = await consulta(sb.from('profissoes').select('id,nome').order('nome'));
    var busca = el('input', { type: 'search', placeholder: 'Pesquisar por nome, matrícula ou função' });
    var filtro = selecao([['ativo', 'Ativos'], ['desligado', 'Desligados'], ['', 'Todos']], 'ativo');
    var podeVinculo = pode('funcionarios.vinculo'), emps = base.empresas || [], mapaE = {}, asoSit = {};
    var verAso = pode('aso.situacao') || pode('sesmt.aso');
    if (verAso) { try { (await rpc('aso_situacoes')).forEach(function (x) { asoSit[x.funcionario_id] = x; }); } catch (e) { verAso = false; } }
    emps.forEach(function (e) { mapaE[e.id] = e; });
    function nomeEmp(id) { var e = mapaE[id]; return e ? (e.nome_fantasia || e.razao_social) + (e.ativa ? '' : ' (inativa)') : ''; }
    var fEmp = selecao([['', 'Todas as empresas'], ['-', 'Sem empresa definida']].concat(emps.map(function (e) { return [e.id, nomeEmp(e.id)]; })), '');
    var form = el('div', { class: 'card', hidden: true }), tabela = el('div', { class: 'tw' }), hist = el('div');
    var novo = el('button', { type: 'button', class: 'btn', text: 'Adicionar funcionário' }); novo.hidden = !podeEditar;
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Funcionários' }), novo]));
    c.appendChild(el('div', { class: 'filtros' }, [el('label', { style: 'flex:1;min-width:240px' }, ['Pesquisar', busca]), el('label', {}, ['Situação', filtro]), el('label', {}, ['Empresa de vínculo', fEmp])]));
    c.appendChild(form); c.appendChild(hist);
    c.appendChild(el('section', { class: 'card' }, [tabela]));
    var dl = el('datalist', { id: 'dlProf' }); profs.forEach(function (p) { dl.appendChild(el('option', { value: p.nome })); }); c.appendChild(dl);

    function abrirForm(f) {
      limpar(form); form.hidden = false;
      var nome = el('input', { value: f ? f.nome : '', required: true }), mat = el('input', { value: f ? (f.matricula || '') : '', inputmode: 'numeric' });
      var fun = el('input', { value: f ? (f.funcao_texto || '') : '', list: 'dlProf' }), adm = el('input', { type: 'date', value: f && f.admissao ? f.admissao : '' });
      var cpf = el('input', { value: f ? (f.cpf || '') : '', inputmode: 'numeric', placeholder: 'opcional' });
      var rg = el('input', { value: f ? (f.rg || '') : '', placeholder: 'opcional' }), rgOrg = el('input', { value: f ? (f.rg_orgao || '') : '', placeholder: 'ex.: SSP' });
      var rgUf = el('input', { value: f ? (f.rg_uf || '') : '', maxlength: '2', placeholder: 'UF', style: 'text-transform:uppercase' });
      var empAtual = f ? f.empresa_id : null;
      var emp = selecao([['', empAtual ? '' : '— sem empresa definida —']].concat(emps.filter(function (e) { return e.ativa || e.id === empAtual; }).map(function (e) { return [e.id, nomeEmp(e.id)]; })), empAtual || '');
      emp.disabled = !podeVinculo;
      var obraPrev = selecao([['', '— não definida —']].concat(base.obras.filter(function (o) { return o.situacao === 'ativa' || (f && f.obra_prevista_id === o.id); }).map(function (o) { return [o.id, nomeObra(o)]; })), f ? (f.obra_prevista_id || '') : '');
      var dtEmp = el('input', { type: 'date', value: hojeISO() }), obsEmp = el('input', { placeholder: 'Motivo da mudança (opcional)' });
      var blocoMud = el('div', { class: 'form', hidden: true }, [el('label', {}, ['Data da mudança de empresa', dtEmp]), el('label', {}, ['Motivo', obsEmp])]);
      emp.onchange = function () { blocoMud.hidden = !(f && emp.value && emp.value !== (empAtual || '')); };
      var msg = el('p', { class: 'msg er', hidden: true });
      var salvar = el('button', { type: 'button', class: 'btn', text: 'Salvar' }), cancelar = el('button', { type: 'button', class: 'btn sec', text: 'Cancelar' });
      form.appendChild(el('h2', { text: f ? 'Editar funcionário' : 'Novo funcionário', style: 'margin-bottom:12px' }));
      form.appendChild(el('div', { class: 'form' }, [el('label', {}, ['Nome completo *', nome]), el('label', {}, ['Matrícula', mat]), el('label', {}, ['Função', fun]), el('label', {}, ['Admissão', adm]), el('label', {}, ['CPF', cpf]),
        el('label', {}, ['RG', rg]), el('label', {}, ['Órgão emissor', rgOrg]), el('label', {}, ['UF do RG', rgUf]),
        el('label', {}, ['Empresa de vínculo' + (podeVinculo ? '' : ' (somente RH/ADM altera)'), emp]),
        el('label', {}, ['Obra onde vai trabalhar (avisa o SESMT sobre integração)', obraPrev])]));
      form.appendChild(blocoMud);
      form.appendChild(el('div', { class: 'acoes', style: 'margin-top:12px' }, [salvar, cancelar])); form.appendChild(msg);
      cancelar.onclick = function () { form.hidden = true; };
      salvar.onclick = async function () {
        var n = nome.value.replace(/\s+/g, ' ').trim(); if (!n) { msg.hidden = false; msg.textContent = 'Informe o nome completo.'; return; }
        salvar.disabled = true;
        try {
          var funcao = fun.value.replace(/\s+/g, ' ').trim(), profId = null;
          if (funcao) {
            var p = profs.filter(function (x) { return chave(x.nome) === chave(funcao); })[0];
            if (!p) { p = await consulta(sb.from('profissoes').insert({ nome: funcao }).select('id,nome').single()); profs.push(p); }
            profId = p.id;
          }
          var cpfN = cpf.value.replace(/\D/g, ''); if (cpfN && cpfN.length !== 11) throw new Error('CPF deve ter 11 dígitos.');
          var uf = rgUf.value.trim().toUpperCase(); if (uf && !/^[A-Z]{2}$/.test(uf)) throw new Error('UF do RG: use 2 letras (ex.: AM).');
          var dados = { nome: n, matricula: mat.value.trim() || null, funcao_texto: funcao || null, profissao_id: profId, admissao: adm.value || null, cpf: cpfN ? cpfN.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : null,
            rg: rg.value.trim() || null, rg_orgao: rgOrg.value.trim().toUpperCase() || null, rg_uf: uf || null, obra_prevista_id: obraPrev.value || null };
          if (f) {
            await consulta(sb.from('funcionarios').update(dados).eq('id', f.id));
            if (podeVinculo && emp.value && emp.value !== (empAtual || '')) await rpc('funcionario_definir_empresa', { p_funcionario: f.id, p_empresa: emp.value, p_data: dtEmp.value || hojeISO(), p_obs: obsEmp.value || null });
          } else {
            if (podeVinculo && emp.value) dados.empresa_id = emp.value;
            await consulta(sb.from('funcionarios').insert(dados));
          }
          form.hidden = true; toast(f ? 'Funcionário atualizado.' : 'Funcionário cadastrado.', 'ok');
          base = await carregarBase(true); pintar();
        } catch (e) { msg.hidden = false; msg.textContent = erroTexto(e); }
        finally { salvar.disabled = false; }
      };
      nome.focus(); form.scrollIntoView({ behavior: 'smooth' });
    }
    async function historico(f) {
      limpar(hist);
      var box = el('section', { class: 'card' }, [el('h2', { text: 'Histórico de ' + f.nome, style: 'margin-bottom:8px' }), el('p', { class: 'nota', text: 'Carregando…' })]);
      hist.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
      var mapaO = {}; base.obras.forEach(function (o) { mapaO[o.id] = o; });
      var regs = await consulta(sb.from('registros_diarios').select('data,status,obra_id,atividade,excluido_em,motivo_exclusao').eq('funcionario_id', f.id).order('data', { ascending: false }).limit(120));
      box.removeChild(box.lastChild);
      if (f.situacao !== 'ativo') box.appendChild(el('p', { class: 'msg av', text: 'DESLIGADO' + (f.desligado_em ? ' em ' + dataBR(f.desligado_em) : '') + (f.desligamento_motivo ? ' · ' + f.desligamento_motivo : '') + (f.desligamento_registrado_por_nome ? ' · registrado por ' + f.desligamento_registrado_por_nome + ' em ' + dataHoraBR(f.desligamento_registrado_em) : '') }));
      box.appendChild(el('p', { class: 'nota', text: 'Empresa de vínculo: ' + (nomeEmp(f.empresa_id) || 'não definida') + (f.cpf ? ' · CPF ' + f.cpf : '') + (f.rg ? ' · RG ' + f.rg + (f.rg_orgao ? ' ' + f.rg_orgao : '') + (f.rg_uf ? '/' + f.rg_uf : '') : '') }));
      var vincs = await consulta(sb.from('funcionarios_vinculos').select('empresa_anterior_id,empresa_nova_id,data_mudanca,observacao,registrado_por_nome,registrado_em').eq('funcionario_id', f.id).order('registrado_em', { ascending: false }));
      if (vincs.length) {
        box.appendChild(el('h2', { text: 'Histórico de empresa de vínculo (' + vincs.length + ')', style: 'font-size:15px;margin:8px 0 4px' }));
        vincs.forEach(function (v) { box.appendChild(el('p', { class: 'nota', text: dataBR(v.data_mudanca) + ': ' + (v.empresa_anterior_id ? nomeEmp(v.empresa_anterior_id) : 'sem empresa') + ' → ' + nomeEmp(v.empresa_nova_id) + (v.observacao ? ' · ' + v.observacao : '') + ' · por ' + (v.registrado_por_nome || '—') + ' em ' + dataHoraBR(v.registrado_em) })); });
      }
      if (pode('contratos.ver')) {
        var cts = (await consulta(sb.from('contratos_situacao').select('*').eq('funcionario_id', f.id).order('criado_em', { ascending: false }))).sort(function (a, b) { return (b.atual ? 2 : a.excluido_em ? -1 : 0) - (a.atual ? 2 : b.excluido_em ? -1 : 0); });
        var evsC = cts.length ? await consulta(sb.from('contratos_eventos').select('contrato_id,tipo,detalhe,em,por_nome').in('contrato_id', cts.map(function (k) { return k.id; })).order('em', { ascending: false })) : [];
        box.appendChild(el('h2', { text: 'Histórico de contratos (' + cts.length + ')', style: 'font-size:15px;margin:8px 0 4px' }));
        if (!cts.length) box.appendChild(el('p', { class: 'nota', text: 'Nenhum contrato registrado.' }));
        cts.forEach(function (k) {
          var stx = ROT_SIT_CONTRATO[k.situacao] || k.situacao, card = el('div', { style: 'border:1px solid ' + (k.atual ? 'var(--azul)' : 'var(--bd)') + ';border-radius:12px;padding:10px 12px;display:grid;gap:8px' + (k.excluido_em ? ';opacity:.6' : '') });
          card.appendChild(el('div', { class: 'acoes', style: 'align-items:center' }, [el('span', { class: 'selo ' + (k.atual ? 'bl' : k.excluido_em ? 'er' : 'ne'), text: k.atual ? 'Contrato atual' : k.excluido_em ? 'Excluído' : 'Anterior' }), el('b', { text: ROT_TIPO_CONTRATO[k.tipo] || k.tipo }), el('span', { class: 'selo ' + (['VIGENTE', 'EFETIVADO', 'EM_EXPERIENCIA', 'PRORROGADO'].indexOf(k.situacao) >= 0 ? 'ok' : k.situacao === 'AGUARDANDO_EFETIVACAO' || k.situacao === 'PENDENTE_DECISAO' ? 'av' : 'ne'), text: stx })]));
          card.appendChild(el('p', { class: 'nota', text: resumoContrato(k) + (k.objeto ? ' · objeto: ' + k.objeto : '') + (k.decisao_por_nome ? ' · última decisão: ' + k.decisao_por_nome + ' em ' + dataHoraBR(k.decisao_em) : '') }));
          var evk = evsC.filter(function (e) { return e.contrato_id === k.id; });
          if (evk.length) card.appendChild(el('details', {}, [el('summary', { text: 'Alterações e justificativas (' + evk.length + ')', style: 'font-size:13px;color:var(--azul)' }),
            el('div', { style: 'display:grid;gap:4px;margin-top:6px' }, evk.map(function (e) { return el('p', { class: 'nota', text: dataHoraBR(e.em) + ' · ' + e.tipo + ' · ' + (e.detalhe || '') + ' · ' + (e.por_nome || '') }); }))]));
          var pk = painelAcoesContrato(Object.assign({ funcionario_nome: f.nome }, k), async function () { await historico(f); });
          if (pk) card.appendChild(pk);
          box.appendChild(card);
        });
      }
      if (pode('integracao.situacao') || pode('sesmt.integracao')) {
        box.appendChild(el('h2', { text: 'Integrações e liberações', style: 'font-size:15px;margin:8px 0 4px' }));
        try {
          var libs = await rpc('liberacoes_obra', { p_funcionario: f.id }), regsI = await consulta(sb.from('integracoes_lista').select('*').eq('funcionario_id', f.id).order('criado_em', { ascending: false }));
          if (!libs.length) box.appendChild(el('p', { class: 'nota', text: 'Nenhuma obra a verificar (sem obra prevista, sem efetivo recente e sem integração registrada).' }));
          libs.forEach(function (l) { var o = base.obras.filter(function (x) { return x.id === l.obra_id; })[0];
            box.appendChild(el('div', { class: 'acoes', style: 'align-items:center' }, [el('b', { text: nomeObra(o), style: 'font-size:14px' }), seloInt(l.integracao), l.aso ? seloAso({ status: l.aso }) : null,
              el('span', { class: 'selo ' + (l.liberado ? 'ok' : 'er'), text: l.liberado ? 'Liberado na obra' : 'Não liberado' }), el('span', { class: 'nota', text: l.origem + (l.pendencias ? ' · ' + l.pendencias : '') })])); });
          if (regsI.length) {
            var tbI = el('tbody');
            regsI.forEach(function (r) { tbI.appendChild(el('tr', { style: r.situacao === 'CANCELADA' ? 'opacity:.55' : '' }, [el('td', { text: r.obra_nome }), el('td', { text: r.tipo_nome }), el('td', { text: r.realizada_em ? dataBR(r.realizada_em) : (r.prevista_em ? 'prevista ' + dataBR(r.prevista_em) : '—') }),
              el('td', { text: r.validade ? dataBR(r.validade) : 'sem validade' }), el('td', {}, [seloInt(r.status)]), el('td', { text: (r.vigente ? '' : 'anterior') + (r.anexo_path ? (r.vigente ? '' : ' · ') + 'com documento' : '') }),
              el('td', {}, [r.anexo_path && pode('sesmt.integracao') ? el('button', { type: 'button', class: 'btn sec min', text: 'Documento', onclick: function () { abrirAnexo(r.anexo_path, 'sesmt-arquivos'); } }) : null])])); });
            box.appendChild(el('div', { class: 'tw' }, [el('table', {}, [el('thead', {}, [el('tr', {}, ['Obra', 'Tipo', 'Realização', 'Validade', 'Situação', 'Registro', ''].map(function (h) { return el('th', { text: h }); }))]), tbI])]));
          }
        } catch (e) { box.appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); }
      }
      var fis = await consulta(sb.from('fichas_avaliacao').select('*').eq('funcionario_id', f.id).order('emitida_em', { ascending: false }));
      box.appendChild(el('h2', { text: 'Fichas de avaliação (' + fis.length + ')', style: 'font-size:15px;margin:8px 0 4px' }));
      fis.forEach(function (x) { box.appendChild(el('div', { class: 'acoes' }, [el('span', { class: 'nota', text: 'Nº ' + x.numero + ' · ' + dataHoraBR(x.emitida_em) + ' · ' + (ROT_SIT_FICHA[x.situacao] || x.situacao) + (x.media != null ? ' · média ' + Number(x.media).toFixed(2) : '') }), el('button', { type: 'button', class: 'btn sec min', text: 'Imprimir', onclick: function () { imprimirFicha(x); } })])); });
      box.appendChild(el('h2', { text: 'Efetivo diário (últimos 120 registros)', style: 'font-size:15px;margin:8px 0 4px' }));
      if (!regs.length) { box.appendChild(el('p', { class: 'nota', text: 'Sem registros.' })); box.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Fechar histórico', style: 'margin-top:10px', onclick: function () { limpar(hist); } })); return; }
      var tb = el('tbody');
      regs.forEach(function (r) { tb.appendChild(el('tr', { style: r.excluido_em ? 'opacity:.55' : '' }, [el('td', { text: dataBR(r.data) }), el('td', { text: (ROTULO_SIT[r.status] || r.status) + (r.excluido_em ? ' (excluído: ' + (r.motivo_exclusao || '') + ')' : '') }), el('td', { text: r.obra_id ? nomeObra(mapaO[r.obra_id]) : '' }), el('td', { text: r.atividade || '' })])); });
      box.appendChild(el('div', { class: 'tw' }, [el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', { text: 'Data' }), el('th', { text: 'Situação' }), el('th', { text: 'Obra' }), el('th', { text: 'Atividade' })])]), tb])]));
      box.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Fechar histórico', style: 'margin-top:10px', onclick: function () { limpar(hist); } }));
    }
    function pintar() {
      var t = chave(busca.value), tb = el('tbody'), n = 0;
      base.funcionarios.forEach(function (f) {
        if (filtro.value === 'ativo' && f.situacao !== 'ativo') return;
        if (filtro.value === 'desligado' && f.situacao === 'ativo') return;
        if (fEmp.value === '-' && f.empresa_id) return;
        if (fEmp.value && fEmp.value !== '-' && f.empresa_id !== fEmp.value) return;
        if (t && chave(f.nome + ' ' + (f.matricula || '') + ' ' + (f.funcao_texto || '')).indexOf(t) < 0) return;
        n++;
        var acoes = el('div', { class: 'acoes' });
        acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Histórico', onclick: function () { historico(f).catch(function (e) { toast(erroTexto(e), 'er'); }); } }));
        if (podeEditar) acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Editar', onclick: function () { abrirForm(f); } }));
        if (podeDesligar) {
          if (f.situacao === 'ativo') acoes.appendChild(el('button', { type: 'button', class: 'btn min perigo', text: 'Desligar', onclick: function () { abrirDesligamento(f); } }));
          else acoes.appendChild(el('button', { type: 'button', class: 'btn min sec', text: 'Reativar', onclick: async function () {
            var m = prompt('Reativar ' + f.nome + '? Informe o motivo (fica no histórico):'); if (!m) return;
            try { await rpc('reativar_funcionario', { p_funcionario: f.id, p_motivo: m }); base = await carregarBase(true); pintar(); toast('Funcionário reativado.', 'ok'); } catch (e) { toast(erroTexto(e), 'er'); }
          } }));
        }
        tb.appendChild(el('tr', {}, [el('td', { text: f.nome }), el('td', { text: f.matricula || '' }), el('td', { text: f.funcao_texto || '' }), el('td', { text: f.admissao ? dataBR(f.admissao) : '' }),
          el('td', {}, [f.empresa_id ? document.createTextNode(nomeEmp(f.empresa_id)) : el('span', { class: 'selo av', text: 'Sem empresa' })]),
          verAso ? el('td', {}, [seloAso(asoSit[f.id])]) : null,
          el('td', {}, [el('span', { class: 'selo ' + (f.situacao === 'ativo' ? 'ok' : 'ne'), text: f.situacao === 'ativo' ? 'Ativo' : 'Desligado' + (f.desligado_em ? ' em ' + dataBR(f.desligado_em) : '') })]), el('td', { text: f.pendencias || '', style: 'font-size:13px;color:var(--av)' }), el('td', {}, [acoes])]));
      });
      limpar(tabela);
      tabela.appendChild(el('p', { class: 'nota', text: n + ' funcionário(s)', style: 'margin-bottom:8px' }));
      tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Nome', 'Matrícula', 'Função', 'Admissão', 'Empresa'].concat(verAso ? ['ASO'] : [], ['Situação', 'Pendências', '']).map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    function abrirDesligamento(f) {
      limpar(form); form.hidden = false;
      var dt = el('input', { type: 'date', value: hojeISO() }), mot = el('input', { placeholder: 'Motivo (opcional)' });
      var ok = el('button', { type: 'button', class: 'btn perigo', text: 'Registrar desligamento' });
      form.appendChild(el('h2', { text: 'Desligar ' + f.nome, style: 'margin-bottom:8px' }));
      form.appendChild(el('p', { class: 'nota', text: 'O funcionário sai das novas chamadas e transferências. Nada é apagado: registros anteriores, relatórios, contratos e fichas continuam no histórico.' }));
      form.appendChild(el('div', { class: 'form' }, [el('label', {}, ['Data do desligamento *', dt]), el('label', {}, ['Motivo', mot])]));
      form.appendChild(el('div', { class: 'acoes', style: 'margin-top:12px' }, [ok, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { form.hidden = true; } })]));
      ok.onclick = async function () {
        if (!dt.value) { toast('Informe a data.', 'er'); return; }
        if (!confirm('Confirmar o desligamento de ' + f.nome + ' em ' + dataBR(dt.value) + '?')) return;
        ok.disabled = true;
        try { await rpc('desligar_funcionario', { p_funcionario: f.id, p_data: dt.value, p_motivo: mot.value }); form.hidden = true; base = await carregarBase(true); pintar(); toast('Desligamento registrado.', 'ok'); }
        catch (e) { toast(erroTexto(e), 'er'); } finally { ok.disabled = false; }
      };
      form.scrollIntoView({ behavior: 'smooth' });
    }
    busca.oninput = pintar; filtro.onchange = pintar; fEmp.onchange = pintar; novo.onclick = function () { abrirForm(null); };
    pintar();
  }

  /* ================= PÁGINA: OBRAS ================= */
  async function pgObras(c) {
    var base = await carregarBase(true), podeEditar = pode('obras.editar');
    var busca = el('input', { type: 'search', placeholder: 'Pesquisar por código, nome ou responsável' });
    var form = el('div', { class: 'card', hidden: true }), tabela = el('div', { class: 'tw' });
    var novo = el('button', { type: 'button', class: 'btn', text: 'Adicionar obra' }); novo.hidden = !podeEditar;
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Obras' }), novo]));
    c.appendChild(busca); c.appendChild(form); c.appendChild(el('section', { class: 'card' }, [tabela]));
    function abrirForm(o) {
      limpar(form); form.hidden = false;
      var cod = el('input', { value: o ? (o.codigo || '') : '' }), nome = el('input', { value: o ? o.nome : '' }), resp = el('input', { value: o ? (o.responsavel || '') : '' });
      var sit = selecao([['ativa', 'Ativa'], ['inativa', 'Inativa']], o ? o.situacao : 'ativa');
      var cli = el('input', { value: o ? (o.cliente || '') : '', placeholder: 'vazio = a própria obra' });
      var msg = el('p', { class: 'msg er', hidden: true }), salvar = el('button', { type: 'button', class: 'btn', text: 'Salvar' });
      form.appendChild(el('h2', { text: o ? 'Editar obra' : 'Nova obra', style: 'margin-bottom:12px' }));
      form.appendChild(el('div', { class: 'form' }, [el('label', {}, ['Código', cod]), el('label', {}, ['Nome da obra *', nome]), el('label', {}, ['Responsável', resp]), el('label', {}, ['Cliente responsável', cli]), el('label', {}, ['Situação', sit])]));
      form.appendChild(el('div', { class: 'acoes', style: 'margin-top:12px' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { form.hidden = true; } })])); form.appendChild(msg);
      salvar.onclick = async function () {
        var n = nome.value.replace(/\s+/g, ' ').trim(); if (!n) { msg.hidden = false; msg.textContent = 'Informe o nome da obra.'; return; }
        salvar.disabled = true;
        try {
          var d = { codigo: cod.value.trim() || null, nome: n, responsavel: resp.value.trim() || null, situacao: sit.value, cliente: cli.value.trim() || null };
          if (o) await consulta(sb.from('obras').update(d).eq('id', o.id)); else await consulta(sb.from('obras').insert(d));
          form.hidden = true; toast(o ? 'Obra atualizada.' : 'Obra cadastrada.', 'ok'); base = await carregarBase(true); pintar();
        } catch (e) { msg.hidden = false; msg.textContent = erroTexto(e); } finally { salvar.disabled = false; }
      };
    }
    function pintar() {
      var t = chave(busca.value), tb = el('tbody');
      base.obras.forEach(function (o) {
        if (t && chave((o.codigo || '') + ' ' + o.nome + ' ' + (o.responsavel || '')).indexOf(t) < 0) return;
        var acoes = el('div', { class: 'acoes' });
        if (podeEditar) acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Editar', onclick: function () { abrirForm(o); } }));
        tb.appendChild(el('tr', {}, [el('td', { text: o.codigo || '' }), el('td', { text: o.nome }), el('td', { text: o.responsavel || '' }), el('td', {}, [el('span', { class: 'selo ' + (o.situacao === 'ativa' ? 'ok' : 'ne'), text: o.situacao })]), el('td', {}, [acoes])]));
      });
      limpar(tabela).appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Código', 'Nome da obra', 'Responsável', 'Situação', ''].map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    busca.oninput = pintar; novo.onclick = function () { abrirForm(null); }; pintar();
  }

  /* ================= PÁGINA: EMPRESAS (ADM e RH — conferido também no banco) ================= */
  function formatarCNPJ(v) { var d = String(v || '').replace(/\D/g, ''); return d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : v; }
  async function pgEmpresas(c) {
    var lista = [], base = await carregarBase(true);
    var busca = el('input', { type: 'search', placeholder: 'Pesquisar por razão social, nome fantasia ou CNPJ' });
    var fSit = selecao([['1', 'Ativas'], ['0', 'Inativas'], ['', 'Todas']], '1');
    var form = el('div', { class: 'card', hidden: true }), tabela = el('div', { class: 'tw' });
    var novo = el('button', { type: 'button', class: 'btn', text: 'Cadastrar empresa' });
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Empresas' }), novo]));
    c.appendChild(el('p', { class: 'nota', text: 'Empresas de vínculo dos funcionários (Masters e terceirizadas/parceiras). Empresa inativa não recebe novos vínculos, mas continua nos históricos. Nada é apagado.' }));
    c.appendChild(el('div', { class: 'filtros' }, [el('label', { style: 'flex:1;min-width:240px' }, ['Pesquisar', busca]), el('label', {}, ['Situação', fSit])]));
    c.appendChild(form); c.appendChild(el('section', { class: 'card' }, [tabela]));
    async function carregar() { lista = await consulta(sb.from('empresas').select('*').order('razao_social')); pintar(); }
    function abrirForm(e) {
      limpar(form); form.hidden = false;
      var rs = el('input', { value: e ? e.razao_social : '' }), nf = el('input', { value: e ? (e.nome_fantasia || '') : '' });
      var cnpj = el('input', { value: e ? formatarCNPJ(e.cnpj) : '', inputmode: 'numeric', placeholder: '00.000.000/0000-00' });
      var sit = selecao([['1', 'Ativa'], ['0', 'Inativa']], e ? (e.ativa ? '1' : '0') : '1'), obs = el('input', { value: e ? (e.observacao || '') : '' });
      var msg = el('p', { class: 'msg er', hidden: true }), salvar = el('button', { type: 'button', class: 'btn', text: 'Salvar' });
      form.appendChild(el('h2', { text: e ? 'Editar empresa' : 'Nova empresa', style: 'margin-bottom:12px' }));
      form.appendChild(el('div', { class: 'form' }, [el('label', {}, ['Razão social *', rs]), el('label', {}, ['Nome fantasia', nf]), el('label', {}, ['CNPJ *', cnpj]), el('label', {}, ['Situação', sit]), el('label', {}, ['Observação', obs])]));
      form.appendChild(el('div', { class: 'acoes', style: 'margin-top:12px' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { form.hidden = true; } })])); form.appendChild(msg);
      salvar.onclick = async function () {
        var r = rs.value.replace(/\s+/g, ' ').trim(), d = cnpj.value.replace(/\D/g, '');
        if (!r) { msg.hidden = false; msg.textContent = 'Informe a razão social.'; return; }
        if (d.length !== 14) { msg.hidden = false; msg.textContent = 'CNPJ deve ter 14 dígitos.'; return; }
        var dup = lista.filter(function (x) { return x.cnpj.replace(/\D/g, '') === d && (!e || x.id !== e.id); })[0];
        if (dup) { msg.hidden = false; msg.textContent = 'CNPJ já cadastrado: ' + dup.razao_social + '.'; return; }
        if (e && e.ativa && sit.value === '0' && !confirm('Desativar ' + r + '? Ela deixa de aparecer para novos vínculos; os vínculos e históricos atuais ficam preservados.')) return;
        salvar.disabled = true;
        try {
          var dados = { razao_social: r, nome_fantasia: nf.value.trim() || null, cnpj: formatarCNPJ(d), ativa: sit.value === '1', observacao: obs.value.trim() || null };
          if (e) await consulta(sb.from('empresas').update(dados).eq('id', e.id)); else await consulta(sb.from('empresas').insert(dados));
          form.hidden = true; toast(e ? 'Empresa atualizada.' : 'Empresa cadastrada.', 'ok'); await carregar(); carregarBase(true);
        } catch (x) { msg.hidden = false; msg.textContent = /cnpj_check/.test(String(x && x.message)) ? 'CNPJ inválido (dígitos verificadores não conferem).' : /empresas_cnpj_uk/.test(String(x && x.message)) ? 'CNPJ já cadastrado.' : erroTexto(x); }
        finally { salvar.disabled = false; }
      };
      rs.focus(); form.scrollIntoView({ behavior: 'smooth' });
    }
    function pintar() {
      var t = chave(busca.value), tb = el('tbody'), qt = {};
      base.funcionarios.forEach(function (f) { if (f.empresa_id && f.situacao === 'ativo') qt[f.empresa_id] = (qt[f.empresa_id] || 0) + 1; });
      lista.forEach(function (e) {
        if (fSit.value === '1' && !e.ativa) return; if (fSit.value === '0' && e.ativa) return;
        if (t && chave(e.razao_social + ' ' + (e.nome_fantasia || '') + ' ' + e.cnpj + ' ' + e.cnpj.replace(/\D/g, '')).indexOf(t) < 0) return;
        tb.appendChild(el('tr', {}, [el('td', { text: e.razao_social }), el('td', { text: e.nome_fantasia || '' }), el('td', { text: formatarCNPJ(e.cnpj) }), el('td', { text: String(qt[e.id] || 0) }),
          el('td', {}, [el('span', { class: 'selo ' + (e.ativa ? 'ok' : 'ne'), text: e.ativa ? 'Ativa' : 'Inativa' })]),
          el('td', {}, [el('button', { type: 'button', class: 'btn sec min', text: 'Editar', onclick: function () { abrirForm(e); } })])]));
      });
      var semEmp = base.funcionarios.filter(function (f) { return f.situacao === 'ativo' && !f.empresa_id; }).length;
      limpar(tabela);
      if (semEmp) tabela.appendChild(el('p', { class: 'msg av', text: semEmp + ' funcionário(s) ativo(s) sem empresa de vínculo definida. Complete em Funcionários → filtro "Sem empresa definida" → Editar.' }));
      tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Razão social', 'Nome fantasia', 'CNPJ', 'Funcionários ativos', 'Situação', ''].map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    busca.oninput = pintar; fSit.onchange = pintar; novo.onclick = function () { abrirForm(null); };
    await carregar();
  }

  /* ================= CONTRATOS: ações de controle (prorrogação legal, Obra Certa, correções) — regras conferidas no banco ================= */
  var ROT_TIPO_CONTRATO = { EXPERIENCIA: 'Experiência', OBRA_CERTA: 'Obra Certa' };
  function resumoContrato(k) {
    if (k.tipo === 'OBRA_CERTA') return 'Obra Certa · início ' + dataBR(k.inicio) + (k.termino ? ' · término ' + dataBR(k.termino) : k.termino_previsto ? ' · previsão ' + dataBR(k.termino_previsto) : ' · sem previsão de término') + (k.obra_nome ? ' · obra ' + k.obra_nome : '');
    return 'Experiência · admissão ' + dataBR(k.admissao) + ' · ' + k.periodo1_dias + (k.periodo2_dias ? ' + ' + k.periodo2_dias : '') + ' dias · venc. ' + dataBR(k.vencimento1) + (k.vencimento2 ? ' / prorrogação ' + dataBR(k.vencimento2) : '') + (k.termino ? ' · término ' + dataBR(k.termino) : '');
  }
  function painelAcoesContrato(x, aoConcluir) {
    if (!pode('contratos.gerir') && !pode('contratos.excluir')) return null;
    var hojeI = hojeISO(), box = el('div', { style: 'display:grid;gap:10px' }), obras = ((S.cache.base || {}).obras || []).filter(function (o) { return o.situacao === 'ativa' || o.id === x.obra_id; });
    async function exec(fn, args, ok) { try { await rpc(fn, args); toast(ok, 'ok'); if (aoConcluir) await aoConcluir(); } catch (e) { toast(erroTexto(e), 'er'); } }
    function bloco(titulo, filhos) { return el('details', { style: 'border:1px solid var(--bd);border-radius:12px;padding:10px 12px;background:var(--card2)' }, [el('summary', { text: titulo, style: 'font-weight:600;color:var(--azul)' }), el('div', { style: 'display:grid;gap:10px;margin-top:10px' }, filhos)]); }
    if (x.excluido_em) {
      box.appendChild(el('p', { class: 'msg er', text: 'Contrato EXCLUÍDO (exclusão lógica) por ' + (x.excluido_por_nome || '—') + ' em ' + dataHoraBR(x.excluido_em) + ' · motivo: ' + (x.excluido_motivo || '—') + '. Não aparece na relação de contratos e não conta nos indicadores.' }));
      if (pode('contratos.excluir')) box.appendChild(el('button', { type: 'button', class: 'btn sec', text: 'Restaurar contrato excluído', style: 'justify-self:start', onclick: function () { var m = prompt('Motivo da restauração:'); if (m) exec('contrato_excluido_restaurar', { p_contrato: x.id, p_motivo: m }, 'Contrato restaurado.'); } }));
      return box;
    }
    function blocoExcluir() {
      if (!pode('contratos.excluir')) return;
      var comEfeitos = ['CANCELADO', 'AGUARDANDO_EFETIVACAO'].indexOf(x.situacao) < 0, mot = el('input', { placeholder: 'Motivo * (ex.: lançado em duplicidade)' }), chk = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' });
      var filhos = [el('p', { class: 'nota', text: 'Exclusão lógica: o contrato sai da relação de contratos e dos indicadores, mas fica registrado (quem, quando e motivo) e pode ser restaurado. O cadastro do funcionário e os outros contratos não são alterados.' + (x.contrato_anterior_id ? ' Se este contrato substituiu uma experiência, ela volta a valer como estava.' : '') }), el('label', {}, ['Motivo', mot])];
      if (comEfeitos) filhos.push(el('label', { style: 'flex-direction:row;align-items:center;gap:10px;font-weight:600' }, [chk, 'Confirmo que foi lançado incorretamente (não assinado, não usado em folha, sem efeitos trabalhistas). Se produziu efeitos, use Cancelar ou Encerrar.']));
      filhos.push(el('button', { type: 'button', class: 'btn perigo', text: 'Excluir contrato', style: 'justify-self:start', onclick: function () {
        if (!mot.value.trim()) { toast('Informe o motivo da exclusão.', 'er'); return; }
        if (comEfeitos && !chk.checked) { toast('Confirme que o contrato foi lançado incorretamente.', 'er'); return; }
        if (confirm('Excluir o contrato de ' + x.funcionario_nome + ' (' + (ROT_TIPO_CONTRATO[x.tipo] || x.tipo) + ')?\n\nO registro é preservado e pode ser restaurado.')) exec('contrato_excluir', { p_contrato: x.id, p_motivo: mot.value, p_sem_efeitos: comEfeitos }, 'Contrato excluído (pode ser restaurado).');
      } }));
      box.appendChild(bloco('Excluir contrato', filhos));
    }
    function blocoEfetivar() {
      var dE = el('input', { type: 'date', value: hojeI }), oE = el('input', { placeholder: 'Informações da decisão (ex.: aprovado pelo gestor)' });
      box.appendChild(bloco('Efetivar funcionário', [el('p', { class: 'nota', text: 'Decisão explícita do RH: o vínculo passa a prazo indeterminado a partir da data informada. ' + (x.tipo === 'OBRA_CERTA' ? 'Para Obra Certa, confirme antes o enquadramento com o DP/jurídico. ' : '') + 'Nenhum cadastro novo é criado.' }),
        el('div', { class: 'acoes', style: 'align-items:end' }, [el('label', {}, ['Data de efetivação *', dE]), el('label', { style: 'flex:1' }, ['Observação', oE])]),
        el('button', { type: 'button', class: 'btn', text: 'Efetivar funcionário', style: 'justify-self:start', onclick: function () { if (!dE.value) { toast('Informe a data de efetivação.', 'er'); return; } if (confirm('Efetivar ' + x.funcionario_nome + ' a partir de ' + dataBR(dE.value) + '?')) exec('contrato_efetivar', { p_contrato: x.id, p_data: dE.value, p_obs: oE.value || null }, 'Funcionário efetivado.'); } })]));
    }
    if (!pode('contratos.gerir')) { blocoExcluir(); return box.childNodes.length ? box : null; }
    var expAberta = x.tipo === 'EXPERIENCIA' && ['EM_EXPERIENCIA', 'PRORROGADO', 'PENDENTE_DECISAO'].indexOf(x.situacao) >= 0;
    if (x.tipo === 'EXPERIENCIA' && x.situacao === 'PRORROGADO') box.appendChild(el('p', { class: 'nota', text: 'Contrato já prorrogado: a lei permite uma única prorrogação (total ' + (x.periodo1_dias + (x.periodo2_dias || 0)) + ' dias).' }));
    if (x.tipo === 'EXPERIENCIA' && (x.situacao === 'EM_EXPERIENCIA' || x.situacao === 'PENDENTE_DECISAO')) {
      var max = 90 - x.periodo1_dias, dias = el('input', { type: 'number', min: '1', max: String(Math.max(max, 1)), value: String(Math.min(x.periodo2_dias || max, max)), style: 'max-width:120px' });
      var prev = el('p', { class: 'msg ok' }), obsP = el('input', { placeholder: 'Observação (opcional)' }), exc = el('input', { placeholder: 'Justificativa da exceção (análise do jurídico/DP)' });
      var retro = hojeI > x.vencimento1, bP = el('button', { type: 'button', class: 'btn', text: 'Registrar prorrogação' });
      function calc() { var d = Number(dias.value) || 0, tot = x.periodo1_dias + d, nv = new Date(x.admissao + 'T12:00:00'); nv.setDate(nv.getDate() + tot - 1);
        if (max < 1) { prev.className = 'msg er'; prev.textContent = 'O 1º período já tem 90 dias: prorrogação não permitida.'; bP.disabled = true; return; }
        if (d < 1 || tot > 90) { prev.className = 'msg er'; prev.textContent = 'Bloqueado: ' + x.periodo1_dias + ' + ' + d + ' = ' + tot + ' dias. O total não pode passar de 90 (máximo ' + max + ' dias de prorrogação).'; bP.disabled = true; return; }
        prev.className = 'msg ok'; prev.textContent = 'Novo vencimento: ' + dataBR(nv.toISOString().slice(0, 10)) + ' · total ' + tot + ' dias.'; bP.disabled = retro && !pode('contratos.excecao'); }
      dias.oninput = calc; calc();
      var filhos = [el('p', { class: 'nota', text: 'Início: ' + dataBR(x.admissao) + ' · vencimento atual: ' + dataBR(x.vencimento1) + ' (' + x.periodo1_dias + ' dias).' }), el('div', { class: 'acoes', style: 'align-items:end' }, [el('label', {}, ['Dias de prorrogação', dias]), el('label', { style: 'flex:1' }, ['Observação', obsP])]), prev];
      if (retro) filhos.push(pode('contratos.excecao') ? el('div', { style: 'display:grid;gap:6px' }, [el('p', { class: 'msg av', text: 'O 1º período terminou em ' + dataBR(x.vencimento1) + '. Prorrogação após o término só como exceção analisada pelo jurídico/DP.' }), exc])
        : el('p', { class: 'msg er', text: 'Bloqueado: o 1º período terminou em ' + dataBR(x.vencimento1) + '. Prorrogação após o término exige análise do jurídico/DP (usuário com permissão de exceção).' }));
      filhos.push(bP);
      bP.onclick = function () { if (retro && !exc.value.trim()) { toast('Informe a justificativa da exceção.', 'er'); return; } if (confirm('Registrar a prorrogação de ' + dias.value + ' dias para ' + x.funcionario_nome + '? Só é permitida uma prorrogação.')) exec('contrato_prorrogar', { p_contrato: x.id, p_dias: Number(dias.value), p_obs: obsP.value || null, p_excecao: retro ? exc.value : null }, 'Prorrogação registrada.'); };
      box.appendChild(bloco('Prorrogar contrato de experiência', filhos));
    }
    if (expAberta) {
      var obsD = el('input', { placeholder: 'Observação da decisão (opcional)' });
      blocoEfetivar();
      box.appendChild(el('div', { class: 'acoes', style: 'align-items:center' }, [obsD,
        el('button', { type: 'button', class: 'btn perigo', text: 'Encerrar experiência', onclick: function () { if (confirm('Registrar ENCERRAMENTO do contrato de ' + x.funcionario_nome + '?\n\nIsto não desliga o funcionário: o desligamento é feito em Funcionários.')) exec('contrato_decidir', { p_contrato: x.id, p_decisao: 'ENCERRAR', p_periodo2: null, p_obs: obsD.value }, 'Encerramento registrado.'); } })]));
      var dEf = el('input', { type: 'date', value: hojeI }), obra = selecao([['', '— obra vinculada —']].concat(obras.map(function (o) { return [o.id, nomeObra(o)]; })), ''), obj = el('input', { placeholder: 'Ex.: execução da estrutura do bloco A' });
      var tPrev = el('input', { type: 'date' }), func = el('input', { value: x.funcao || '' }), just = el('textarea', { placeholder: 'Por que o vínculo muda para Obra Certa' }), excA = el('input', { placeholder: 'Justificativa da exceção (se a data ficar após o fim da experiência)' });
      var val = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' });
      var fimExp = x.vencimento2 || x.vencimento1;
      box.appendChild(bloco('Alterar tipo de contrato: Experiência → Obra Certa', [
        el('p', { class: 'nota', text: 'Contrato atual: ' + resumoContrato(x) + '. Ao confirmar, a experiência é encerrada no dia anterior à data efetiva e fica no histórico; o contrato por Obra Certa passa a ser o vigente do mesmo funcionário (sem novo cadastro e sem etapa de efetivação).' }),
        el('div', { class: 'form' }, [el('label', {}, ['Data efetiva *', dEf]), el('label', {}, ['Obra vinculada *', obra]), el('label', { style: 'grid-column:1/-1' }, ['Objeto do contrato *', obj]),
          el('label', {}, ['Previsão de término', tPrev]), el('label', {}, ['Função', func]), el('label', { style: 'grid-column:1/-1' }, ['Justificativa *', just])]),
        pode('contratos.excecao') ? el('label', {}, ['Exceção legal (só se a data efetiva for depois de ' + dataBR(fimExp) + ')', excA]) : el('p', { class: 'nota', text: 'A data efetiva deve ficar entre ' + dataBR(x.admissao) + ' (exclusive) e ' + dataBR(fimExp) + ' + 1 dia; fora disso exige exceção do jurídico/DP.' }),
        el('label', { style: 'flex-direction:row;align-items:center;gap:10px;font-weight:600' }, [val, 'Confirmo que as condições legais da alteração foram validadas pelo DP/jurídico']),
        el('button', { type: 'button', class: 'btn', text: 'Alterar para Obra Certa', style: 'justify-self:start', onclick: function () {
          if (!val.checked) { toast('Confirme a validação legal pelo DP/jurídico.', 'er'); return; }
          if (!confirm('Alterar o contrato de ' + x.funcionario_nome + ' para Obra Certa a partir de ' + dataBR(dEf.value) + '?\n\nA experiência será encerrada e ficará no histórico.')) return;
          exec('contrato_alterar_para_obra_certa', { p_contrato: x.id, p: { data_efetiva: dEf.value, obra_id: obra.value, objeto: obj.value, termino_previsto: tPrev.value, funcao: func.value, justificativa: just.value, validacao_legal: true, excecao: excA.value || null } }, 'Contrato alterado para Obra Certa (vigente).');
        } })]));
    }
    if (x.situacao === 'AGUARDANDO_EFETIVACAO') {
      var obsE = el('input', { placeholder: 'Observação (ex.: documento assinado em …)' }), podeEf = x.inicio <= hojeI;
      box.appendChild(el('p', { class: 'msg av', text: 'Alteração para Obra Certa registrada por ' + (x.validacao_legal_por_nome || '—') + ', a partir de ' + dataBR(x.inicio) + '. ' + (podeEf ? 'Pronta para efetivar.' : 'Só pode ser efetivada a partir dessa data.') }));
      box.appendChild(el('div', { class: 'acoes', style: 'align-items:center' }, [obsE,
        el('button', { type: 'button', class: 'btn', text: 'Efetivar alteração', disabled: !podeEf, onclick: function () { if (confirm('Efetivar a alteração? A experiência será encerrada em ' + dataBR(new Date(new Date(x.inicio + 'T12:00:00').getTime() - 864e5).toISOString().slice(0, 10)) + ' e o contrato por Obra Certa ficará vigente.')) exec('contrato_alteracao_efetivar', { p_contrato: x.id, p_obs: obsE.value || null }, 'Alteração efetivada.'); } }),
        el('button', { type: 'button', class: 'btn perigo', text: 'Cancelar alteração', onclick: function () { var m = prompt('Motivo do cancelamento (o registro e o histórico são preservados):'); if (m) exec('contrato_alteracao_cancelar', { p_contrato: x.id, p_motivo: m }, 'Alteração cancelada. O contrato de experiência continua como estava.'); } })]));
      var cIni = el('input', { type: 'date', value: x.inicio }), cObra = selecao(obras.map(function (o) { return [o.id, nomeObra(o)]; }), x.obra_id), cObj = el('input', { value: x.objeto || '' }), cPrev = el('input', { type: 'date', value: x.termino_previsto || '' }), cMot = el('input', { placeholder: 'Motivo da correção *' });
      box.appendChild(bloco('Corrigir dados da alteração', [el('div', { class: 'form' }, [el('label', {}, ['Data efetiva', cIni]), el('label', {}, ['Obra', cObra]), el('label', { style: 'grid-column:1/-1' }, ['Objeto', cObj]), el('label', {}, ['Previsão de término', cPrev]), el('label', {}, ['Motivo *', cMot])]),
        el('button', { type: 'button', class: 'btn sec', text: 'Salvar correção', style: 'justify-self:start', onclick: function () { exec('contrato_alteracao_corrigir', { p_contrato: x.id, p: { data_efetiva: cIni.value, obra_id: cObra.value, objeto: cObj.value, termino_previsto: cPrev.value }, p_motivo: cMot.value }, 'Correção registrada.'); } })]));
    }
    if (x.tipo === 'OBRA_CERTA' && (x.situacao === 'VIGENTE' || x.situacao === 'PRORROGADO')) {
      var limite = new Date(x.inicio + 'T12:00:00'); limite.setFullYear(limite.getFullYear() + 2); limite.setDate(limite.getDate() - 1); var limI = limite.toISOString().slice(0, 10);
      var nT = el('input', { type: 'date', min: x.termino_previsto || x.inicio, max: limI }), mP = el('input', { placeholder: 'Motivo * (ex.: etapa da obra estendida)' }), eP = el('input', { placeholder: 'Justificativa da exceção (jurídico/DP)' });
      var fP = [el('p', { class: 'nota', text: 'Término atual: ' + (x.termino_previsto ? dataBR(x.termino_previsto) : 'sem previsão') + (x.termino_previsto_original && x.termino_previsto_original !== x.termino_previsto ? ' (original ' + dataBR(x.termino_previsto_original) + ')' : '') + ' · limite legal de 2 anos: ' + dataBR(limI) + '. O contrato continua ativo com a situação "Prorrogado", sem pendência.' }),
        el('div', { class: 'acoes', style: 'align-items:end' }, [el('label', {}, ['Novo término *', nT]), el('label', { style: 'flex:1' }, ['Motivo', mP])])];
      if ((x.prorrogacoes || 0) >= 1) fP.push(pode('contratos.excecao') ? el('div', { style: 'display:grid;gap:6px' }, [el('p', { class: 'msg av', text: 'Já prorrogado ' + x.prorrogacoes + 'x. Nova prorrogação pode tornar o contrato por prazo indeterminado (CLT art. 451): só como exceção analisada.' }), eP])
        : el('p', { class: 'msg er', text: 'Já prorrogado: nova prorrogação exige exceção do jurídico/DP (usuário com permissão de exceção).' }));
      fP.push(el('button', { type: 'button', class: 'btn', text: 'Registrar prorrogação', style: 'justify-self:start', disabled: (x.prorrogacoes || 0) >= 1 && !pode('contratos.excecao'), onclick: function () {
        if (!nT.value || !mP.value.trim()) { toast('Informe o novo término e o motivo.', 'er'); return; }
        if (confirm('Prorrogar a Obra Certa de ' + x.funcionario_nome + ' até ' + dataBR(nT.value) + '?')) exec('contrato_obra_prorrogar', { p_contrato: x.id, p_novo_termino: nT.value, p_motivo: mP.value, p_excecao: eP.value || null }, 'Prorrogação registrada.');
      } }));
      box.appendChild(bloco('Prorrogar contrato por Obra Certa', fP));
      blocoEfetivar();
      var dT = el('input', { type: 'date', value: hojeI }), mT = el('input', { placeholder: 'Motivo (ex.: conclusão da etapa) *' });
      box.appendChild(bloco('Encerrar contrato por Obra Certa', [el('div', { class: 'acoes', style: 'align-items:end' }, [el('label', {}, ['Data de término', dT]), el('label', { style: 'flex:1' }, ['Motivo', mT])]),
        el('button', { type: 'button', class: 'btn perigo', text: 'Registrar encerramento', style: 'justify-self:start', onclick: function () { if (confirm('Encerrar o contrato por Obra Certa em ' + dataBR(dT.value) + '? Isto não desliga o funcionário.')) exec('contrato_obra_encerrar', { p_contrato: x.id, p_data: dT.value, p_motivo: mT.value }, 'Contrato encerrado.'); } })]));
    }
    blocoExcluir();
    if (x.situacao === 'CANCELADO') box.appendChild(el('button', { type: 'button', class: 'btn sec', text: 'Restaurar contrato cancelado', style: 'justify-self:start', onclick: function () { var m = prompt('Motivo da restauração:'); if (m) exec('contrato_restaurar', { p_contrato: x.id, p_motivo: m }, 'Contrato restaurado.'); } }));
    return box.childNodes.length ? box : null;
  }

  /* ================= PÁGINA: CONTRATOS DE TRABALHO (ADM, RH e autorizados — conferido também no banco) ================= */
  var ROT_SIT_CONTRATO = { EM_EXPERIENCIA: 'Em experiência', PRORROGADO: 'Prorrogado', EFETIVADO: 'Efetivado', ENCERRADO: 'Encerrado', PENDENTE_DECISAO: 'Decisão pendente', CANCELADO: 'Cancelado',
    CONVERTIDO: 'Encerrado (alterado p/ Obra Certa)', AGUARDANDO_EFETIVACAO: 'Alteração aguardando efetivação', VIGENTE: 'Vigente' };
  var ROT_ALERTA = { VENCIDO_SEM_DECISAO: ['Vencido sem decisão', 'er'], VENCE_EM_BREVE: ['Vence em breve', 'av'], DECISAO_PENDENTE: ['Decisão pendente', 'av'], EM_DIA: ['Em dia', 'ok'], CONCLUIDO: ['Concluído', 'ne'] };
  async function lerConfigRH() {
    var l = await consulta(sb.from('rh_config').select('chave,valor'));
    var c = {}; l.forEach(function (x) { c[x.chave] = x.valor; });
    return { auto: c.renovacao_automatica !== false, p1: Number(c.periodo1_padrao_dias || 45), p2: Number(c.periodo2_padrao_dias || 45), alerta: Number(c.alerta_antecedencia_dias || 7) };
  }
  async function pgContratos(c) {
    if (!pode('contratos.ver')) { limpar(c).appendChild(el('p', { class: 'msg er', text: 'Seu usuário não tem acesso a Contratos de Trabalho.' })); return; }
    var podeGerirCt = pode('contratos.gerir');
    var base = await carregarBase(true), cfg = await lerConfigRH();
    var busca = el('input', { type: 'search', placeholder: 'Pesquisar por nome ou matrícula' });
    var fAlerta = selecao([['', 'Todos os alertas'], ['VENCIDO_SEM_DECISAO', 'Vencidos sem decisão'], ['VENCE_EM_BREVE', 'Vencem em breve'], ['DECISAO_PENDENTE', 'Decisão pendente'], ['EM_DIA', 'Em dia'], ['CONCLUIDO', 'Concluídos']], S.ctAlerta || '');
    var fSit = selecao([['', 'Todas as situações']].concat(Object.keys(ROT_SIT_CONTRATO).map(function (k) { return [k, ROT_SIT_CONTRATO[k]]; }), [['EXCLUIDO', 'Excluídos (exclusão lógica)']]), '');
    var kpis = el('div', { class: 'kpis' }), painel = el('div'), tabela = el('div', { class: 'tw' });
    var bImp = el('button', { type: 'button', class: 'btn', text: 'Importar planilha de contratos' });
    var bNovo = el('button', { type: 'button', class: 'btn sec', text: 'Novo contrato' });
    var bCfg = el('button', { type: 'button', class: 'btn sec', text: 'Configuração' });
    if (!podeGerirCt) { bImp.hidden = true; bNovo.hidden = true; bCfg.hidden = true; }
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Contratos de Trabalho' }), el('div', { class: 'acoes' }, [bImp, bNovo, bCfg])]));
    c.appendChild(el('p', { class: 'nota', text: 'Contratos de experiência. Renovação automática: ' + (cfg.auto ? 'LIGADA (' + cfg.p1 + ' + ' + cfg.p2 + ' dias)' : 'DESLIGADA (só o 1º período: ' + cfg.p1 + ' dias)') +
      '. O sistema controla prazos e alertas; a decisão de prorrogar, efetivar ou encerrar é sempre registrada pelo RH.' }));
    var fGrupo = selecao([['', 'Todas as situações'], ['1', 'Pendências vencidas'], ['2', 'Decisões aguardando o RH'], ['3', 'Aguardando outros setores'], ['5', 'Em vigor, em dia'], ['4', 'Resolvidas']], S.ctGrupo || '');
    var emps = base.empresas || [], fEmp = selecao([['', 'Todas as empresas'], ['-', 'Sem empresa definida']].concat(emps.map(function (e) { return [e.id, e.nome_fantasia || e.razao_social]; })), '');
    var fObra = selecao([['', 'Todas as obras']].concat(base.obras.map(function (o) { return [o.id, nomeObra(o)]; })), '');
    var resps = []; base.obras.forEach(function (o) { if (o.responsavel && resps.indexOf(o.responsavel) < 0) resps.push(o.responsavel); }); resps.sort();
    var fResp = selecao([['', 'Todos os responsáveis']].concat(resps.map(function (r) { return [r, r]; })), '');
    c.appendChild(kpis); c.appendChild(painel);
    c.appendChild(el('div', { class: 'filtros' }, [el('label', { style: 'flex:1;min-width:200px' }, ['Pesquisar', busca]), el('label', {}, ['Prioridade', fGrupo]), el('label', {}, ['Situação do contrato', fSit]),
      el('label', {}, ['Empresa de vínculo', fEmp]), el('label', {}, ['Obra', fObra]), el('label', {}, ['Responsável da obra', fResp])]));
    c.appendChild(el('section', { class: 'card' }, [tabela]));
    var lista = [], mapaF = {}, mapaO = {}, mapaE = {};
    base.funcionarios.forEach(function (f) { mapaF[f.id] = f; }); base.obras.forEach(function (o) { mapaO[o.id] = o; }); emps.forEach(function (e) { mapaE[e.id] = e; });
    var GRUPOS = { 1: ['Pendências vencidas que exigem decisão', 'er'], 2: ['Decisões aguardando o RH (prazo próximo)', 'av'], 3: ['Aguardando providência de outros setores', 'bl'], 5: ['Contratos em vigor, em dia', 'ne'], 4: ['Situações resolvidas', 'ok'] };
    var ORDEM_G = [1, 2, 3, 5, 4];
    // Prioridade calculada a cada carga a partir dos dados reais de cada módulo (contrato, fichas, ASO, integrações): nada é marcado à mão.
    async function carregar() {
      var hojeI = hojeISO();
      var r = await Promise.all([
        consulta(sb.from('contratos_situacao').select('*')),
        (pode('fichas.gerir') || pode('fichas.emitir')) ? consulta(sb.from('fichas_avaliacao').select('id,contrato_id,funcionario_id,situacao,emitida_em')).catch(function () { return []; }) : [],
        (pode('aso.situacao') || pode('sesmt.aso')) ? rpc('aso_situacoes').catch(function () { return []; }) : [],
        (pode('integracao.situacao') || pode('sesmt.integracao')) ? rpc('liberacoes_obra', { p_funcionario: null }).catch(function () { return []; }) : [],
        pode('efetivo.ver') ? consulta(sb.from('registros_diarios').select('funcionario_id,obra_id,data').gte('data', new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10)).is('excluido_em', null).order('data', { ascending: false })).catch(function () { return []; }) : []
      ]);
      var asoM = {}, libM = {}, fichM = {}, obraM = {};
      r[2].forEach(function (a) { asoM[a.funcionario_id] = a; });
      r[3].forEach(function (l) { if (!l.liberado) (libM[l.funcionario_id] = libM[l.funcionario_id] || []).push(l); });
      r[1].forEach(function (f) { if (f.contrato_id) (fichM[f.contrato_id] = fichM[f.contrato_id] || []).push(f); });
      r[4].forEach(function (g) { if (g.obra_id && !obraM[g.funcionario_id]) obraM[g.funcionario_id] = g.obra_id; });
      lista = r[0].map(function (x) {
        var f = mapaF[x.funcionario_id] || {}, aberto = !x.excluido_em && ['EM_EXPERIENCIA', 'PRORROGADO', 'PENDENTE_DECISAO', 'VIGENTE', 'AGUARDANDO_EFETIVACAO'].indexOf(x.situacao) >= 0;
        var vfin = x.vencimento_final || x.vencimento2 || x.vencimento1, prazo = x.proximo_vencimento || vfin, rh = [], outros = [], g;
        if (x.alerta === 'VENCIDO_SEM_DECISAO') rh.push({ t: x.tipo === 'OBRA_CERTA' ? 'Obra Certa com término previsto vencido (' + dataBR(vfin) + '): registrar encerramento ou revisar' : 'Contrato vencido sem decisão (venceu ' + dataBR(vfin) + ')', tipo: 'er' });
        else if (x.situacao === 'AGUARDANDO_EFETIVACAO') rh.push({ t: 'Alteração para Obra Certa aguardando efetivação (a partir de ' + dataBR(x.inicio) + ')', tipo: x.inicio < hojeI ? 'er' : 'av' });
        else if (x.alerta === 'DECISAO_PENDENTE') rh.push({ t: prazo && prazo < hojeI ? 'Decisão pendente com prazo vencido (' + dataBR(prazo) + ')' : 'Decisão pendente: efetivar, prorrogar ou encerrar' + (prazo ? ' até ' + dataBR(prazo) : ''), tipo: prazo && prazo < hojeI ? 'er' : 'av' });
        else if (x.alerta === 'VENCE_EM_BREVE' && x.tipo === 'OBRA_CERTA') rh.push({ t: 'Obra Certa com término previsto em ' + dataBR(prazo) + ': confirmar encerramento ou revisar a previsão', tipo: 'av' });
        else if (x.alerta === 'VENCE_EM_BREVE') rh.push({ t: (x.vencimento2 && hojeI > x.vencimento1 ? 'Prorrogação vence em ' : '1º período vence em ') + dataBR(prazo) + ': decidir', tipo: 'av' });
        if (aberto && f.situacao && f.situacao !== 'ativo') rh.push({ t: 'Funcionário desligado com contrato aberto: registrar o encerramento', tipo: 'av' });
        (fichM[x.id] || []).forEach(function (fi) {
          if (['EMITIDA', 'PENDENTE_PREENCHIMENTO', 'AGUARDANDO_DEVOLUCAO'].indexOf(fi.situacao) >= 0) outros.push({ t: 'Avaliação aguardando devolução da obra', setor: 'Obra/gestor' });
          else if (fi.situacao === 'RECEBIDA') outros.push({ t: 'Avaliação recebida: concluir a ficha', setor: 'RH (fichas)' });
        });
        if (f.situacao === 'ativo') {
          var a = asoM[x.funcionario_id]; if (a && ['VENCIDO', 'SEM_ASO', 'PENDENTE'].indexOf(a.status) >= 0) outros.push({ t: 'ASO: ' + (ROT_ASO_ST[a.status] || [a.status])[0], setor: 'SESMT' });
          (libM[x.funcionario_id] || []).forEach(function (l) { if (l.integracao !== 'INTEGRADO' && l.integracao !== 'VENCENDO') outros.push({ t: 'Integração pendente na obra ' + ((mapaO[l.obra_id] || {}).nome || ''), setor: 'SESMT' }); });
        }
        if (x.excluido_em) { rh = []; outros = []; }
        if (rh.some(function (p) { return p.tipo === 'er'; })) g = 1;
        else if (rh.length) g = 2;
        else if (aberto && outros.length) g = 3;
        else if (aberto) g = 5;
        else g = 4;
        var obraId = f.obra_prevista_id || obraM[x.funcionario_id] || null;
        return Object.assign({}, x, { grupo: g, prazo: prazo, pendRH: rh, pendOutros: outros, empresa_id: f.empresa_id || null, obra_id: obraId, responsavel: obraId && mapaO[obraId] ? mapaO[obraId].responsavel : null });
      }).sort(function (a, b) { var d = ORDEM_G.indexOf(a.grupo) - ORDEM_G.indexOf(b.grupo); if (d) return d;
        var pa = a.prazo || '9999', pb = b.prazo || '9999'; if (a.grupo === 4) return (b.decisao_em || b.vencimento_final || '').localeCompare(a.decisao_em || a.vencimento_final || ''); return pa.localeCompare(pb) || a.funcionario_nome.localeCompare(b.funcionario_nome); });
      limpar(kpis);
      [[1, 'Pendências vencidas', 'color:var(--er)'], [2, 'Decisões aguardando o RH', 'color:var(--av)'], [3, 'Aguardando outros setores', 'color:var(--bl)'], [5, 'Em vigor, em dia', ''], [4, 'Resolvidas', 'color:var(--ok)']].forEach(function (k) {
        kpis.appendChild(el('button', { type: 'button', class: 'card kpi', onclick: function () { fGrupo.value = String(k[0]); S.ctGrupo = fGrupo.value; pintar(); } }, [el('small', { text: k[1] }), el('b', { text: String(lista.filter(function (x) { return x.atual && x.grupo === k[0]; }).length), style: k[2] })]));
      });
      pintar(); if (typeof atualizarPendencias === 'function') atualizarPendencias();
    }
    S.recarregarContratos = function () { carregar().catch(function () { /* mantém a tela */ }); };
    function pintar() {
      var t = chave(busca.value), tb = el('tbody'), n = 0, gAtual = null;
      lista.forEach(function (x) {
        if (fSit.value === 'EXCLUIDO') { if (!x.excluido_em) return; }
        else { if (!x.atual) return; if (fSit.value && x.situacao !== fSit.value) return; }
        if (fGrupo.value && String(x.grupo) !== fGrupo.value) return;
        if (fEmp.value === '-' && x.empresa_id) return; if (fEmp.value && fEmp.value !== '-' && x.empresa_id !== fEmp.value) return;
        if (fObra.value && x.obra_id !== fObra.value) return;
        if (fResp.value && x.responsavel !== fResp.value) return;
        if (t && chave(x.funcionario_nome + ' ' + (x.matricula || '')).indexOf(t) < 0) return;
        n++;
        if (x.grupo !== gAtual) { gAtual = x.grupo; var gr = GRUPOS[x.grupo];
          tb.appendChild(el('tr', {}, [el('td', { colspan: '7', style: 'background:var(--card2);padding:10px 12px;font-weight:700;font-size:13px;letter-spacing:.02em' }, [el('span', { class: 'selo ' + gr[1], text: gr[0] })])])); }
        var cor = { 1: 'var(--er)', 2: '#B7791F', 3: 'var(--bl)', 5: 'transparent', 4: 'transparent' }[x.grupo];
        var pend = el('div', { style: 'display:grid;gap:4px' });
        x.pendRH.forEach(function (p) { pend.appendChild(el('span', { class: 'selo ' + p.tipo, style: 'white-space:normal', text: 'RH · ' + p.t })); });
        x.pendOutros.forEach(function (p) { pend.appendChild(el('span', { class: 'selo ' + (x.grupo === 4 ? 'ne' : 'bl'), style: 'white-space:normal', text: p.setor + ' · ' + p.t })); });
        if (!x.pendRH.length && !x.pendOutros.length) pend.appendChild(el('span', { class: 'nota', text: x.grupo === 4 ? 'Decisão registrada' + (x.decisao_por_nome ? ' por ' + x.decisao_por_nome : '') : 'Sem pendências' }));
        var o = x.obra_id ? mapaO[x.obra_id] : null, e = x.empresa_id ? mapaE[x.empresa_id] : null;
        tb.appendChild(el('tr', { style: 'box-shadow:inset 4px 0 0 ' + cor + (x.grupo === 1 ? ';background:color-mix(in srgb,var(--erbg) 45%,transparent)' : '') }, [
          el('td', {}, [el('b', { text: x.funcionario_nome }), el('br'), el('small', { class: 'nota', text: (x.matricula || 's/ matrícula') + (x.funcionario_situacao !== 'ativo' ? ' · DESLIGADO' : '') + (e ? ' · ' + (e.nome_fantasia || e.razao_social) : '') })]),
          el('td', {}, [el('span', { text: o ? nomeObra(o) : '—' }), o && o.responsavel ? el('small', { class: 'nota', style: 'display:block', text: 'Resp.: ' + o.responsavel }) : null]),
          el('td', { text: dataBR(x.admissao) }),
          el('td', {}, [el('span', { text: x.tipo === 'OBRA_CERTA' ? 'Desde ' + dataBR(x.inicio) + (x.termino_previsto ? ' · prev. ' + dataBR(x.termino_previsto) : '') : dataBR(x.vencimento1) + (x.vencimento2 ? ' / ' + dataBR(x.vencimento2) : '') }),
            el('small', { class: 'nota', style: 'display:block', text: ROT_TIPO_CONTRATO[x.tipo] || x.tipo })]),
          el('td', {}, [el('span', { class: 'selo ' + (x.situacao === 'PENDENTE_DECISAO' || x.situacao === 'AGUARDANDO_EFETIVACAO' ? 'av' : x.situacao === 'EFETIVADO' || x.situacao === 'VIGENTE' || x.situacao === 'PRORROGADO' ? 'ok' : 'ne'), text: x.excluido_em ? 'Excluído' : ROT_SIT_CONTRATO[x.situacao] || x.situacao }),
            x.grupo !== 4 && x.prazo ? el('small', { class: 'nota', style: 'display:block;margin-top:4px', text: 'Prazo: ' + dataBR(x.prazo) }) : null]),
          el('td', { style: 'min-width:240px' }, [pend]),
          el('td', {}, [el('button', { type: 'button', class: 'btn sec min', text: 'Abrir', onclick: function () { detalhe(x.id).catch(function (e2) { toast(erroTexto(e2), 'er'); }); } })])
        ]));
      });
      limpar(tabela);
      tabela.appendChild(el('p', { class: 'nota', text: n + (fSit.value === 'EXCLUIDO' ? ' contrato(s) excluído(s)' : ' funcionário(s) · um contrato atual por funcionário (anteriores ficam no histórico)') + ' · ordem: vencidos → prazo próximo → outros setores → em dia → resolvidos (dentro de cada grupo, o prazo mais urgente primeiro)', style: 'margin-bottom:8px' }));
      if (n) tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Funcionário', 'Obra', 'Admissão', 'Vencimentos', 'Contrato', 'Pendências', ''].map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    busca.oninput = pintar; fGrupo.onchange = function () { S.ctGrupo = fGrupo.value; pintar(); }; fSit.onchange = pintar; fEmp.onchange = pintar; fObra.onchange = pintar; fResp.onchange = pintar;

    async function detalhe(id) {
      var x = (await consulta(sb.from('contratos_situacao').select('*').eq('id', id)))[0];
      var ev = await consulta(sb.from('contratos_eventos').select('*').eq('contrato_id', id).order('em', { ascending: false }));
      var fichas = await consulta(sb.from('fichas_avaliacao').select('*').eq('contrato_id', id).order('emitida_em', { ascending: false }));
      limpar(painel);
      var box = el('section', { class: 'card', style: 'display:grid;gap:10px;border:1px solid var(--azul)' });
      var aberto = ['EM_EXPERIENCIA', 'PRORROGADO', 'PENDENTE_DECISAO'].indexOf(x.situacao) >= 0;
      box.appendChild(el('div', { class: 'cab' }, [el('h2', { text: x.funcionario_nome + (x.matricula ? ' · ' + x.matricula : '') }),
        el('button', { type: 'button', class: 'btn sec min', text: 'Fechar', onclick: function () { limpar(painel); } })]));
      box.appendChild(el('div', { class: 'form' }, [
        el('p', {}, [el('small', { text: 'Admissão' }), el('br'), el('b', { text: dataBR(x.admissao) })]),
        x.tipo === 'EXPERIENCIA' ? el('p', {}, [el('small', { text: '1º período' }), el('br'), el('b', { text: x.periodo1_dias + ' dias → ' + dataBR(x.vencimento1) })]) : el('p', {}, [el('small', { text: 'Início Obra Certa' }), el('br'), el('b', { text: dataBR(x.inicio) })]),
        x.tipo === 'EXPERIENCIA' ? el('p', {}, [el('small', { text: '2º período (prorrogação)' }), el('br'), el('b', { text: x.periodo2_dias ? x.periodo2_dias + ' dias → ' + dataBR(x.vencimento2) : 'não definido' })]) : el('p', {}, [el('small', { text: 'Término previsto' }), el('br'), el('b', { text: (x.termino ? 'encerrado em ' + dataBR(x.termino) : x.termino_previsto ? dataBR(x.termino_previsto) : 'sem previsão') + (x.prorrogacoes ? ' · prorrogado ' + x.prorrogacoes + 'x' : '') })]),
        el('p', {}, [el('small', { text: 'Situação' }), el('br'), el('b', { text: (x.excluido_em ? 'EXCLUÍDO · ' : '') + ROT_SIT_CONTRATO[x.situacao] + (x.efetivacao_data ? ' em ' + dataBR(x.efetivacao_data) : '') + (x.decisao_por_nome ? ' · por ' + x.decisao_por_nome + ' em ' + dataHoraBR(x.decisao_em) : '') })]),
        el('p', {}, [el('small', { text: 'Função / departamento' }), el('br'), el('b', { text: (x.funcao || '—') + ' / ' + (x.departamento || '—') })]),
        el('p', {}, [el('small', { text: 'Tipo de contrato' }), el('br'), el('b', { text: ROT_TIPO_CONTRATO[x.tipo] || x.tipo })])
      ]));
      if (x.tipo === 'OBRA_CERTA') box.appendChild(el('p', { class: 'msg ok', text: resumoContrato(x) + ' · objeto: ' + (x.objeto || '—') + (x.justificativa ? ' · justificativa: ' + x.justificativa : '') }));
      if (x.pendencia) box.appendChild(el('p', { class: 'msg av', text: x.pendencia }));
      if (x.funcionario_situacao !== 'ativo') box.appendChild(el('p', { class: 'msg av', text: 'Funcionário desligado. O contrato e as fichas continuam no histórico.' }));
      var obs = el('input', { placeholder: 'Observação da decisão (opcional)' });
      var diasP2 = el('input', { type: 'number', min: '1', max: String(90 - x.periodo1_dias), value: String(x.periodo2_dias || Math.min(cfg.p2, 90 - x.periodo1_dias)), style: 'max-width:120px' });
      async function acao(nome, args, msgOk) { try { await rpc(nome, args); toast(msgOk, 'ok'); await carregar(); await detalhe(id); } catch (e) { toast(erroTexto(e), 'er'); } }
      var pac = painelAcoesContrato(x, async function () { await carregar(); await detalhe(id); });
      if (pac) { box.appendChild(el('h2', { text: 'Ações do RH', style: 'font-size:16px' })); box.appendChild(pac); }
      if (aberto && podeGerirCt && x.tipo === 'EXPERIENCIA' && !x.excluido_em) {
        var p1 = el('input', { type: 'number', min: '1', max: '90', value: String(x.periodo1_dias), style: 'max-width:110px' });
        var p2 = el('input', { type: 'number', min: '0', max: '89', value: x.periodo2_dias ? String(x.periodo2_dias) : '', style: 'max-width:110px', placeholder: 'vazio' });
        var mot = el('input', { placeholder: 'Motivo do ajuste' });
        box.appendChild(el('details', {}, [el('summary', { text: 'Ajustar prazos deste contrato (ex.: 30 + 60, 60 + 30)', style: 'cursor:pointer;color:var(--azul)' }),
          el('div', { class: 'acoes', style: 'align-items:end;margin-top:8px' }, [el('label', {}, ['1º período (dias)', p1]), el('label', {}, ['2º período (dias)', p2]), el('label', { style: 'flex:1' }, ['Motivo', mot]),
            el('button', { type: 'button', class: 'btn sec', text: 'Salvar prazos', onclick: function () { acao('contrato_definir_periodos', { p_contrato: id, p_periodo1: Number(p1.value), p_periodo2: p2.value ? Number(p2.value) : null, p_motivo: mot.value }, 'Prazos atualizados.'); } })])]));
      }
      var txtObs = el('input', { placeholder: 'Anotação no histórico do contrato' });
      if (podeGerirCt) box.appendChild(el('div', { class: 'acoes' }, [txtObs, el('button', { type: 'button', class: 'btn sec min', text: 'Anotar', onclick: function () { acao('contrato_observacao', { p_contrato: id, p_texto: txtObs.value }, 'Anotação registrada.'); } }),
        el('button', { type: 'button', class: 'btn sec min', text: 'Emitir ficha de avaliação', onclick: function () { S.fichaFunc = x.funcionario_id; irPara('fichas'); } }),
        x.situacao !== 'CANCELADO' && !x.excluido_em ? el('button', { type: 'button', class: 'btn perigo min', text: 'Cancelar contrato', onclick: function () { var m = prompt('Motivo do cancelamento (o registro é preservado):'); if (m) acao('contrato_cancelar', { p_contrato: id, p_motivo: m }, 'Contrato cancelado.'); } }) : null]));
      box.appendChild(el('h2', { text: 'Fichas de avaliação (' + fichas.length + ')', style: 'font-size:16px' }));
      if (!fichas.length) box.appendChild(el('p', { class: 'nota', text: 'Nenhuma ficha vinculada.' }));
      fichas.forEach(function (f) { box.appendChild(el('div', { class: 'acoes' }, [el('span', { text: 'Nº ' + f.numero + ' · ' + dataHoraBR(f.emitida_em) + ' · ' + (ROT_SIT_FICHA[f.situacao] || f.situacao) + (f.media != null ? ' · média ' + Number(f.media).toFixed(2) : '') + (f.parecer ? ' · ' + ROT_PARECER[f.parecer] : '') }),
        el('button', { type: 'button', class: 'btn sec min', text: 'Imprimir', onclick: function () { imprimirFicha(f); } })])); });
      box.appendChild(el('h2', { text: 'Histórico do contrato', style: 'font-size:16px' }));
      var tb = el('tbody');
      ev.forEach(function (e) { tb.appendChild(el('tr', {}, [el('td', { text: dataHoraBR(e.em) }), el('td', { text: e.tipo }), el('td', { text: e.detalhe || '' }), el('td', { text: e.por_nome || '' })])); });
      box.appendChild(el('div', { class: 'tw' }, [el('table', {}, [el('thead', {}, [el('tr', {}, ['Quando', 'Evento', 'Detalhe', 'Por'].map(function (h) { return el('th', { text: h }); }))]), tb])]));
      painel.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
    }

    bNovo.onclick = function () {
      limpar(painel);
      var ativos = base.funcionarios.filter(function (f) { return f.situacao === 'ativo'; });
      var fs = selecao([['', 'Selecione o funcionário']].concat(ativos.map(function (f) { return [f.id, f.nome + (f.matricula ? ' (' + f.matricula + ')' : '')]; })), '');
      var adm = el('input', { type: 'date' }), p1 = el('input', { type: 'number', min: '1', max: '90', value: String(cfg.p1) });
      var p2 = el('input', { type: 'number', min: '0', max: '89', value: cfg.auto ? String(cfg.p2) : '', placeholder: 'vazio = sem 2º período' }), ob = el('input');
      fs.onchange = function () { var f = ativos.filter(function (x) { return x.id === fs.value; })[0]; if (f && f.admissao) adm.value = f.admissao; };
      var salvar = el('button', { type: 'button', class: 'btn', text: 'Criar contrato' });
      painel.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'Novo contrato de experiência' }),
        el('div', { class: 'form' }, [el('label', {}, ['Funcionário *', fs]), el('label', {}, ['Admissão *', adm]), el('label', {}, ['1º período (dias)', p1]), el('label', {}, ['2º período (dias)', p2]), el('label', {}, ['Observação', ob])]),
        el('p', { class: 'nota', text: 'Prazos preenchidos pela configuração (' + (cfg.auto ? 'renovação automática ' + cfg.p1 + ' + ' + cfg.p2 : 'só ' + cfg.p1 + ' dias') + '). Altere se o contrato tiver prazos diferentes. Total máximo: 90 dias.' }),
        el('div', { class: 'acoes' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { limpar(painel); } })])]));
      salvar.onclick = async function () {
        if (!fs.value || !adm.value) { toast('Escolha o funcionário e a admissão.', 'er'); return; }
        salvar.disabled = true;
        try { var id = await rpc('contrato_criar', { p_funcionario: fs.value, p_admissao: adm.value, p_periodo1: Number(p1.value), p_periodo2: p2.value ? Number(p2.value) : null, p_obs: ob.value }); toast('Contrato criado.', 'ok'); await carregar(); await detalhe(id); }
        catch (e) { toast(/contratos_func_adm/.test(String(e && e.message)) ? 'Já existe contrato para este funcionário com essa admissão.' : erroTexto(e), 'er'); } finally { salvar.disabled = false; }
      };
    };

    bCfg.onclick = function () {
      limpar(painel);
      var auto = el('input', { type: 'checkbox' }); auto.checked = cfg.auto;
      var p1 = el('input', { type: 'number', min: '1', max: '90', value: String(cfg.p1) }), p2 = el('input', { type: 'number', min: '1', max: '89', value: String(cfg.p2) }), al = el('input', { type: 'number', min: '0', max: '60', value: String(cfg.alerta) });
      var salvar = el('button', { type: 'button', class: 'btn', text: 'Salvar configuração' });
      painel.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'Configuração dos contratos de experiência' }),
        el('label', { class: 'lin' }, [auto, el('span', { text: 'Renovação automática do contrato de experiência (calcula o 2º período automaticamente nos contratos novos)' })]),
        el('div', { class: 'form' }, [el('label', {}, ['1º período padrão (dias)', p1]), el('label', {}, ['2º período padrão (dias)', p2]), el('label', {}, ['Alertar quantos dias antes do vencimento', al])]),
        el('p', { class: 'nota', text: 'Vale para contratos novos. Contratos existentes mantêm os prazos (ajuste em cada contrato, se precisar). A renovação automática só calcula prazos e alertas: a decisão é sempre do RH.' }),
        el('div', { class: 'acoes' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Fechar', onclick: function () { limpar(painel); } })])]));
      salvar.onclick = async function () {
        if (Number(p1.value) + Number(p2.value) > 90) { toast('O total da experiência não pode passar de 90 dias.', 'er'); return; }
        salvar.disabled = true;
        try {
          var pares = [['renovacao_automatica', auto.checked], ['periodo1_padrao_dias', Number(p1.value)], ['periodo2_padrao_dias', Number(p2.value)], ['alerta_antecedencia_dias', Number(al.value)]];
          for (var i = 0; i < pares.length; i++) await consulta(sb.from('rh_config').update({ valor: pares[i][1] }).eq('chave', pares[i][0]));
          toast('Configuração salva.', 'ok'); pgContratos(c);
        } catch (e) { toast(erroTexto(e), 'er'); } finally { salvar.disabled = false; }
      };
    };

    bImp.onclick = function () {
      limpar(painel);
      var arq = el('input', { type: 'file', accept: '.xls,.xlsx' }), preencher = el('input', { type: 'checkbox' });
      var res = el('div', { style: 'display:grid;gap:8px' }), linhas = null;
      painel.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'Importar planilha "Vencimentos de Contratos"' }),
        el('p', { class: 'nota', text: 'Layout do RH: Cod · Nome do Funcionário · Departamento · Função · Admissão · Vencimento Experiência · Prorrogação Experiência. Primeiro é mostrada uma PRÉVIA; nada é gravado até você confirmar. Reimportar o mesmo arquivo não duplica nada.' }),
        el('label', {}, ['Arquivo (.xls ou .xlsx)', arq]),
        el('label', { class: 'lin' }, [preencher, el('span', { text: 'Preencher no cadastro apenas campos VAZIOS (admissão, função). Nunca substitui o que já existe.' })]),
        res, el('button', { type: 'button', class: 'btn sec min', text: 'Fechar', onclick: function () { limpar(painel); } })]));
      arq.onchange = async function () {
        limpar(res).appendChild(el('p', { class: 'nota', text: 'Lendo o arquivo…' }));
        try { linhas = await lerPlanilhaContratos(arq.files[0]); await previa(); }
        catch (e) { limpar(res).appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); }
      };
      function bloco(titulo, itens, fmt, tipo) {
        var d = el('details', { open: itens.length > 0 && tipo !== 'ok' }, [el('summary', { text: titulo + ': ' + itens.length, style: 'cursor:pointer;font-weight:700' + (tipo === 'er' && itens.length ? ';color:var(--er)' : '') })]);
        var ul = el('ul', { style: 'margin:6px 0 0 18px;font-size:14px' }); itens.forEach(function (i) { ul.appendChild(el('li', { text: fmt(i) })); }); d.appendChild(ul); return d;
      }
      function mostrar(r) {
        limpar(res);
        res.appendChild(el('p', { class: 'msg ' + (r.confirmado ? 'ok' : 'av'), text: r.confirmado ? 'Importação concluída.' : 'PRÉVIA — nada foi gravado ainda. Confira e confirme.' }));
        res.appendChild(bloco('Linhas lidas', [], function () { return ''; }, 'ok')); res.lastChild.firstChild.textContent = 'Linhas lidas: ' + r.linhas;
        res.appendChild(bloco('Funcionários encontrados no cadastro', r.funcionarios_encontrados, function (i) { return i.cod + ' — ' + i.nome; }, 'ok'));
        res.appendChild(bloco('Novos cadastros de funcionário', r.novos_cadastros, function (i) { return i.cod + ' — ' + i.nome + ' (' + (i.funcao || '') + ', admissão ' + dataBR(i.admissao) + ')'; }, 'av'));
        res.appendChild(bloco('Contratos ' + (r.confirmado ? 'importados' : 'a importar'), r.contratos_novos, function (i) { return i.cod + ' — ' + i.nome + ' · ' + i.periodos + ' dias · ' + (ROT_SIT_CONTRATO[i.situacao] || i.situacao); }, 'ok'));
        res.appendChild(bloco('Contratos que já existem (não duplicados)', r.contratos_ja_existentes, function (i) { return i.cod + ' — ' + i.nome; }, 'ok'));
        res.appendChild(bloco('Divergências com o cadastro (cadastro NÃO alterado)', r.divergencias, function (i) { return 'Linha ' + i.linha + ' · ' + i.cod + ' — ' + i.nome + ': ' + i.problema + (i.importa ? '' : ' [não importado]'); }, 'er'));
        res.appendChild(bloco('Duplicidades no arquivo', r.duplicidades, function (i) { return 'Linha ' + i.linha + ' · ' + i.cod + ' — ' + i.nome + ': ' + i.problema; }, 'er'));
        res.appendChild(bloco('Inconsistências para o RH analisar', r.inconsistencias, function (i) { return 'Linha ' + i.linha + ' · ' + i.nome + ': ' + i.problema + (i.importa ? ' [importado como pendente]' : ' [não importado]'); }, 'er'));
        if (!r.confirmado && (r.contratos_novos.length || r.novos_cadastros.length)) {
          var conf = el('button', { type: 'button', class: 'btn', text: 'Confirmar importação (' + r.contratos_novos.length + ' contrato(s), ' + r.novos_cadastros.length + ' cadastro(s) novo(s))' });
          conf.onclick = async function () { conf.disabled = true; try { var r2 = await rpc('contratos_importar', { p_linhas: linhas, p_confirmar: true, p_preencher_vazios: preencher.checked }); mostrar(r2); await carregar(); S.cache.base = null; } catch (e) { toast(erroTexto(e), 'er'); conf.disabled = false; } };
          res.appendChild(conf);
        }
      }
      async function previa() { mostrar(await rpc('contratos_importar', { p_linhas: linhas, p_confirmar: false, p_preencher_vazios: preencher.checked })); }
      preencher.onchange = function () { if (linhas) previa().catch(function (e) { toast(erroTexto(e), 'er'); }); };
    };
    S.recarregarContratos = function () { carregar().catch(function () { /* mantém */ }); };
    await carregar();
  }

  // Lê o .xls/.xlsx do RH no próprio aparelho (SheetJS, carregado só quando necessário).
  function carregarSheetJS() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise(function (ok, falha) {
      var s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      s.onload = function () { ok(window.XLSX); }; s.onerror = function () { falha(new Error('Não foi possível carregar o leitor de planilhas. Verifique a internet.')); };
      document.head.appendChild(s);
    });
  }
  async function lerPlanilhaContratos(arquivo) {
    if (!arquivo) throw new Error('Escolha o arquivo.');
    var X = await carregarSheetJS();
    var bytes = new Uint8Array(await arquivo.arrayBuffer());
    if (!bytes.length) throw new Error('O arquivo "' + arquivo.name + '" chegou vazio (0 bytes). Se ele está no Google Drive/OneDrive, baixe para o aparelho e escolha de novo.');
    var assinatura = Array.prototype.slice.call(bytes, 0, 8).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join(' ');
    var wb = X.read(bytes, { type: 'array', cellDates: false });
    var ws = wb.Sheets[wb.SheetNames[0]];
    var m = X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    var iCab = -1, col = {};
    for (var i = 0; i < Math.min(m.length, 15) && iCab < 0; i++) {
      var r = m[i].map(chave);
      if (r.indexOf('cod') >= 0 && r.some(function (c) { return c.indexOf('nome') === 0; })) {
        iCab = i;
        r.forEach(function (c, j) {
          if (c === 'cod') col.cod = j; else if (c.indexOf('nome') === 0) col.nome = j; else if (c.indexOf('departamento') === 0) col.dep = j;
          else if (c.indexOf('funcao') === 0) col.fun = j; else if (c.indexOf('admissao') === 0) col.adm = j;
          else if (c.indexOf('vencimento') === 0) col.venc = j; else if (c.indexOf('prorrogacao') === 0) col.pror = j;
        });
      }
    }
    if (iCab < 0 || col.adm == null || col.venc == null) {
      var lido = m.slice(0, 3).map(function (l) { return l.filter(function (v) { return v !== ''; }).slice(0, 7).join(' | '); }).join(' / ');
      throw new Error('Layout não reconhecido: falta o cabeçalho "Cod / Nome do Funcionário / Admissão / Vencimento Experiência". Lido no arquivo (aba "' + wb.SheetNames[0] + '"): ' + (lido || 'nada') + ' · ' + arquivo.name + ', ' + bytes.length + ' bytes, início ' + assinatura + ', leitor ' + (X.version || '?') + '. Alternativa: abra no Excel e use "Salvar como" .xlsx.');
    }
    function data(v) {
      if (v === '' || v == null) return '';
      if (typeof v === 'number') { var d = X.SSF.parse_date_code(v); return d ? d.y + '-' + String(d.m).padStart(2, '0') + '-' + String(d.d).padStart(2, '0') : ''; }
      var t = String(v).trim(), b = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (b) return b[3] + '-' + b[2].padStart(2, '0') + '-' + b[1].padStart(2, '0');
      return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : t;   // texto (ex.: "PRORROGAR?") segue como está
    }
    var out = [];
    for (var k = iCab + 1; k < m.length; k++) {
      var l = m[k]; if (!String(l[col.cod] || '').trim() && !String(l[col.nome] || '').trim()) continue;
      out.push({ linha: k + 1, cod: String(l[col.cod]).trim(), nome: String(l[col.nome] || '').trim(), departamento: col.dep != null ? String(l[col.dep] || '').trim() : '',
        funcao: col.fun != null ? String(l[col.fun] || '').trim() : '', admissao: data(l[col.adm]), vencimento: data(l[col.venc]), prorrogacao: col.pror != null ? data(l[col.pror]) : '' });
    }
    if (!out.length) throw new Error('Nenhum contrato encontrado no arquivo.');
    return out;
  }

  /* ================= PÁGINA: FICHAS DE AVALIAÇÃO (todos os usuários autenticados) ================= */
  var CRITERIOS = [
    ['assiduidade', '1) Assiduidade', 'Comparecimento regular ao trabalho, sem faltas injustificadas.'],
    ['conhecimento', '2) Conhecimento técnico', 'Domínio das atividades da função e da execução correta e segura.'],
    ['equipe', '3) Trabalho em equipe', 'Colaboração com colegas e liderança, bom relacionamento.'],
    ['pontualidade', '4) Pontualidade', 'Cumprimento dos horários de entrada, saída e intervalos.'],
    ['dinamico', '5) Dinâmico', 'Proatividade, iniciativa e agilidade na execução das tarefas.'],
    ['disponibilidade', '6) Disponibilidade fora da jornada', 'Disponibilidade para horas extras, fins de semana e paradas.'],
    ['zelo', '7) Zelo dos equipamentos e materiais', 'Cuidado, conservação e uso correto de ferramentas, EPIs e materiais.']
  ];
  var ROT_SIT_FICHA = { EMITIDA: 'Emitida', PENDENTE_PREENCHIMENTO: 'Pendente de preenchimento', AGUARDANDO_DEVOLUCAO: 'Aguardando devolução', RECEBIDA: 'Recebida', CONCLUIDA: 'Concluída', CANCELADA: 'Cancelada' };
  var ROT_PARECER = { EFETIVAR: 'Efetivar', PRORROGAR: 'Prorrogar experiência', DESLIGAR: 'Desligar' };
  function notaDe(f, k) { return f['nota_' + k]; }

  async function pgFichas(c) {
    var base = await carregarBase(true), gerir = pode('fichas.gerir');
    var mapaO = {}; base.obras.forEach(function (o) { mapaO[o.id] = o; });
    var bEmitir = el('button', { type: 'button', class: 'btn', text: 'Emitir ficha' });
    var form = el('div'), tabela = el('div', { class: 'tw' });
    var busca = el('input', { type: 'search', placeholder: 'Funcionário' });
    var fObra = selecao([['', 'Todas as obras']].concat(base.obras.map(function (o) { return [o.id, nomeObra(o)]; })), '');
    var fSit = selecao([['', 'Todas as situações']].concat(Object.keys(ROT_SIT_FICHA).map(function (k) { return [k, ROT_SIT_FICHA[k]]; })), '');
    var fCont = selecao([['', 'Com ou sem contrato'], ['com', 'Vinculadas a contrato'], ['sem', 'Sem contrato']], '');
    var fDe = el('input', { type: 'date' }), fAte = el('input', { type: 'date' });
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Fichas de Avaliação' }), bEmitir]));
    c.appendChild(el('p', { class: 'nota', text: gerir ? 'Você vê todas as fichas e pode alterar situação e resultados (RH/gestão).' : 'Você vê as fichas que emitiu. Alterar resultados e concluir fichas é feito pelo RH/gestão.' }));
    c.appendChild(form);
    c.appendChild(el('div', { class: 'filtros' }, [el('label', { style: 'flex:1;min-width:180px' }, ['Pesquisar', busca]), el('label', {}, ['Obra', fObra]), el('label', {}, ['Situação', fSit]), el('label', {}, ['Contrato', fCont]), el('label', {}, ['Emitida de', fDe]), el('label', {}, ['até', fAte])]));
    c.appendChild(el('section', { class: 'card' }, [tabela]));
    var lista = [];
    async function carregar() { lista = await consulta(sb.from('fichas_avaliacao').select('*').order('emitida_em', { ascending: false }).limit(500)); pintar(); }
    function pintar() {
      var t = chave(busca.value), tb = el('tbody'), n = 0;
      lista.forEach(function (f) {
        if (t && chave(f.funcionario_nome).indexOf(t) < 0) return;
        if (fObra.value && f.obra_id !== fObra.value) return;
        if (fSit.value && f.situacao !== fSit.value) return;
        if (fCont.value === 'com' && !f.contrato_id) return; if (fCont.value === 'sem' && f.contrato_id) return;
        var dia = String(f.emitida_em).slice(0, 10); if (fDe.value && dia < fDe.value) return; if (fAte.value && dia > fAte.value) return;
        n++;
        var acoes = el('div', { class: 'acoes' });
        acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Imprimir', onclick: function () { imprimirFicha(f); } }));
        if (f.situacao !== 'CONCLUIDA' && f.situacao !== 'CANCELADA') acoes.appendChild(botaoAnexar(f, carregar));
        if (f.anexo_path) acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Ver ficha assinada', onclick: function () { abrirAnexo(f.anexo_path); } }));
        if (gerir) acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Gerir', onclick: function () { gerirFicha(f); } }));
        tb.appendChild(el('tr', {}, [el('td', { text: f.numero }), el('td', {}, [el('b', { text: f.funcionario_nome }), el('br'), el('small', { text: (f.funcao || '') + (f.contrato_id ? ' · contrato vinculado' : '') })]),
          el('td', { text: f.obra_id ? nomeObra(mapaO[f.obra_id]) : '—' }), el('td', { text: dataHoraBR(f.emitida_em) + ' · ' + (f.emitida_por_nome || '') }),
          el('td', {}, [el('span', { class: 'selo ' + (f.situacao === 'CONCLUIDA' ? 'ok' : f.situacao === 'CANCELADA' ? 'ne' : 'av'), text: ROT_SIT_FICHA[f.situacao] })]),
          el('td', { text: (f.media != null ? Number(f.media).toFixed(2) : '—') + (f.parecer ? ' · ' + ROT_PARECER[f.parecer] : '') }), el('td', {}, [acoes])]));
      });
      limpar(tabela);
      tabela.appendChild(el('p', { class: 'nota', text: n + ' ficha(s)', style: 'margin-bottom:8px' }));
      if (n) tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Nº', 'Funcionário', 'Obra', 'Emissão', 'Situação', 'Média / parecer', ''].map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    [busca, fObra, fSit, fCont, fDe, fAte].forEach(function (x) { x.oninput = pintar; x.onchange = pintar; });

    function abrirEmissao(funcId) {
      limpar(form);
      var ativos = base.funcionarios.filter(function (f) { return f.situacao === 'ativo'; });
      var fs = selecao([['', 'Selecione o funcionário']].concat(ativos.map(function (f) { return [f.id, f.nome + (f.matricula ? ' (' + f.matricula + ')' : '')]; })), funcId || '');
      var ob = selecao([['', 'Sem obra']].concat(base.obras.filter(function (o) { return o.situacao === 'ativa'; }).map(function (o) { return [o.id, nomeObra(o)]; })), '');
      var info = el('p', { class: 'nota' }), notas = {}, grade = el('div', { class: 'tw' });
      var parecer = selecao([['', 'Sem parecer (preencher à mão)'], ['EFETIVAR', 'Efetivar'], ['PRORROGAR', 'Prorrogar experiência'], ['DESLIGAR', 'Desligar']], '');
      var obs = el('textarea', { rows: '3', placeholder: 'Observações (opcional)' }), aval = el('input', { value: S.usuario.nome, placeholder: 'Avaliador (líder / encarregado)' });
      var media = el('b', { text: '—' });
      function pintarInfo() { var f = ativos.filter(function (x) { return x.id === fs.value; })[0]; info.textContent = f ? 'Função: ' + (f.funcao_texto || '—') + ' · Admissão: ' + (f.admissao ? dataBR(f.admissao) : '—') + ' · Os vencimentos do contrato entram na ficha automaticamente.' : ''; }
      fs.onchange = pintarInfo; pintarInfo();
      var tb = el('tbody');
      CRITERIOS.forEach(function (cr) {
        var tr = el('tr', {}, [el('td', {}, [el('b', { text: cr[1] }), el('br'), el('small', { text: cr[2] })])]);
        for (var v = 0; v <= 10; v++) (function (v) {
          var b = el('button', { type: 'button', class: 'btn sec min', text: String(v), style: 'min-width:34px;padding:4px', 'aria-pressed': 'false' });
          b.onclick = function () { var ja = notas[cr[0]] === v; tr.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); x.classList.add('sec'); }); if (ja) delete notas[cr[0]]; else { notas[cr[0]] = v; b.setAttribute('aria-pressed', 'true'); b.classList.remove('sec'); } calc(); };
          tr.appendChild(el('td', {}, [b]));
        })(v);
        tb.appendChild(tr);
      });
      function calc() { var k = Object.keys(notas); media.textContent = k.length === 7 ? (k.reduce(function (s, x) { return s + notas[x]; }, 0) / 7).toFixed(2) : (k.length ? k.length + '/7 critérios' : '—'); }
      grade.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', { text: 'Critério (toque na nota; toque de novo para apagar)' })].concat([0,1,2,3,4,5,6,7,8,9,10].map(function (n) { return el('th', { text: n }); })))]), tb]));
      var bNotas = el('button', { type: 'button', class: 'btn', text: 'Emitir com as notas e imprimir' });
      var bBranco = el('button', { type: 'button', class: 'btn sec', text: 'Emitir em branco e imprimir' });
      form.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px;border:1px solid var(--azul)' }, [el('h2', { text: 'Emitir ficha de avaliação — período de experiência' }),
        el('div', { class: 'form' }, [el('label', {}, ['Funcionário *', fs]), el('label', {}, ['Obra', ob]), el('label', {}, ['Avaliador', aval])]), info,
        el('details', {}, [el('summary', { text: 'Preencher as notas no aplicativo (opcional)', style: 'cursor:pointer;color:var(--azul);font-weight:700' }), grade,
          el('p', {}, ['Média final (soma ÷ 7): ', media]), el('div', { class: 'form' }, [el('label', {}, ['Parecer', parecer]), el('label', {}, ['Observações', obs])])]),
        el('div', { class: 'acoes' }, [bNotas, bBranco, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { limpar(form); } })])]));
      async function emitir(comNotas) {
        if (!fs.value) { toast('Selecione o funcionário.', 'er'); return; }
        if (comNotas && Object.keys(notas).length && Object.keys(notas).length < 7) { if (!confirm('Só ' + Object.keys(notas).length + ' dos 7 critérios têm nota. Emitir assim mesmo?')) return; }
        bNotas.disabled = bBranco.disabled = true;
        try {
          var r = await rpc('ficha_emitir', { p: { client_uuid: novoId(), funcionario_id: fs.value, obra_id: ob.value, notas: comNotas ? notas : {}, parecer: comNotas ? parecer.value : '', observacoes: comNotas ? obs.value : '', avaliador_nome: aval.value } });
          var f = (await consulta(sb.from('fichas_avaliacao').select('*').eq('id', r.id)))[0];
          toast('Ficha nº ' + r.numero + ' emitida.', 'ok'); limpar(form); await carregar(); imprimirFicha(f);
        } catch (e) { toast(erroTexto(e), 'er'); } finally { bNotas.disabled = bBranco.disabled = false; }
      }
      bNotas.onclick = function () { emitir(true); }; bBranco.onclick = function () { emitir(false); };
      form.scrollIntoView({ behavior: 'smooth' });
    }
    bEmitir.onclick = function () { abrirEmissao(''); };

    function gerirFicha(f) {
      limpar(form);
      var sit = selecao(Object.keys(ROT_SIT_FICHA).map(function (k) { return [k, ROT_SIT_FICHA[k]]; }), f.situacao);
      var campos = {}, linhas = CRITERIOS.map(function (cr) { var i = el('input', { type: 'number', min: '0', max: '10', value: notaDe(f, cr[0]) == null ? '' : String(notaDe(f, cr[0])), style: 'max-width:80px' }); campos[cr[0]] = i; return el('label', {}, [cr[1], i]); });
      var parecer = selecao([['', '—'], ['EFETIVAR', 'Efetivar'], ['PRORROGAR', 'Prorrogar experiência'], ['DESLIGAR', 'Desligar']], f.parecer || '');
      var obs = el('textarea', { rows: '3' }); obs.value = f.observacoes || '';
      var salvar = el('button', { type: 'button', class: 'btn', text: 'Salvar' });
      form.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'Ficha nº ' + f.numero + ' — ' + f.funcionario_nome + ' (RH/gestão)' }),
        el('p', { class: 'nota', text: 'Lance aqui as notas da ficha devolvida (se foi preenchida à mão), o parecer e a situação. Tudo fica no histórico (auditoria).' }),
        el('div', { class: 'form' }, linhas.concat([el('label', {}, ['Parecer', parecer]), el('label', {}, ['Situação', sit])])), el('label', {}, ['Observações', obs]),
        el('div', { class: 'acoes' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Fechar', onclick: function () { limpar(form); } })])]));
      salvar.onclick = async function () {
        var n = {}; for (var k in campos) { if (campos[k].value !== '') { var v = Number(campos[k].value); if (!(v >= 0 && v <= 10)) { toast('Notas de 0 a 10.', 'er'); return; } n[k] = v; } }
        salvar.disabled = true;
        try { await rpc('ficha_gerir', { p_ficha: f.id, p: { notas: n, parecer: parecer.value, observacoes: obs.value, situacao: sit.value } }); toast('Ficha atualizada.', 'ok'); limpar(form); await carregar(); }
        catch (e) { toast(erroTexto(e), 'er'); } finally { salvar.disabled = false; }
      };
      form.scrollIntoView({ behavior: 'smooth' });
    }
    S.recarregarFichas = function () { carregar().catch(function () { /* mantém */ }); };
    await carregar();
    if (S.fichaFunc) { var id = S.fichaFunc; S.fichaFunc = null; abrirEmissao(id); }
  }

  function botaoAnexar(f, depois) {
    var inp = el('input', { type: 'file', accept: 'image/*,application/pdf', hidden: true });
    var b = el('button', { type: 'button', class: 'btn sec min', text: f.anexo_path ? 'Substituir anexo' : 'Anexar ficha assinada' });
    b.onclick = function () { inp.click(); };
    inp.onchange = async function () {
      var arq = inp.files[0]; if (!arq) return;
      b.disabled = true; b.textContent = 'Enviando…';
      try {
        var blob = /^image\//.test(arq.type) ? await reduzirImagem(arq, 1800, 0.82) : arq;
        if (blob.size > 5 * 1024 * 1024) throw new Error('Arquivo maior que 5 MB.');
        var ext = blob.type === 'application/pdf' ? 'pdf' : 'jpg';
        var caminho = 'fichas/' + f.id + '/' + Date.now() + '.' + ext;
        var up = await sb.storage.from('rh-documentos').upload(caminho, blob, { contentType: blob.type, upsert: false });
        if (up.error) throw up.error;
        await rpc('ficha_anexar', { p_ficha: f.id, p_path: caminho });
        toast('Ficha assinada anexada. Situação: Recebida.', 'ok'); if (depois) await depois();
      } catch (e) { toast(erroTexto(e), 'er'); } finally { b.disabled = false; b.textContent = 'Anexar ficha assinada'; }
    };
    return el('span', {}, [b, inp]);
  }
  function reduzirImagem(arq, max, q) {
    return new Promise(function (ok) {
      var img = new Image(), url = URL.createObjectURL(arq);
      img.onload = function () {
        var e = Math.min(1, max / Math.max(img.width, img.height)), cv = document.createElement('canvas');
        cv.width = Math.round(img.width * e); cv.height = Math.round(img.height * e);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
        cv.toBlob(function (b) { ok(b || arq); }, 'image/jpeg', q);
      };
      img.onerror = function () { URL.revokeObjectURL(url); ok(arq); };
      img.src = url;
    });
  }
  async function abrirAnexo(caminho, bucket) {
    var r = await sb.storage.from(bucket || 'rh-documentos').createSignedUrl(caminho, 300);
    if (r.error) { toast(erroTexto(r.error), 'er'); return; }
    window.open(r.data.signedUrl, '_blank', 'noopener');
  }

  // Impressão no MODELO OFICIAL da Ficha de Avaliação (A4), igual ao documento do RH.
  function imprimirFicha(f) {
    function esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
    var riscar = f.vencimento2 && hojeISO() > String(f.vencimento1 || '');
    var linhasCrit = CRITERIOS.map(function (cr) {
      var n = notaDe(f, cr[0]), cel = '';
      for (var v = 0; v <= 10; v++) cel += '<td class="n">' + (n === v ? 'X' : '') + '</td>';
      return '<tr><td class="crit"><b>' + esc(cr[1]) + '</b><br><i>' + esc(cr[2]) + '</i></td>' + cel + '</tr>';
    }).join('');
    var obsLinhas = String(f.observacoes || '').split(/\n/).concat(['', '', '', '', '']).slice(0, 5).map(function (l) { return '<div class="lin">' + esc(l) + '</div>'; }).join('');
    function x(p) { return f.parecer === p ? 'X' : '&nbsp;&nbsp;'; }
    var html = '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Ficha de Avaliação nº ' + esc(f.numero) + ' — ' + esc(f.funcionario_nome) + '</title><style>' +
      '@page{size:A4;margin:12mm 15mm 10mm 15mm}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#222;margin:0;font-size:9.5pt}' +
      '.topo{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #C8102E;padding-bottom:8px;margin-bottom:12px}.topo img{height:40px}' +
      '.tt{text-align:right}.tt b{display:block;color:#1F3A6E;font-size:14pt}.tt span{color:#C8102E;font-weight:700;font-size:11pt}' +
      'table{width:100%;border-collapse:collapse;margin-bottom:12px}td,th{border:1px solid #7F8DA6;padding:3px 5px;vertical-align:top}' +
      '.sec{background:#1F3A6E;color:#fff;font-weight:700;font-size:9.5pt;padding:4px 6px}.lb{font-size:7pt;font-weight:700;color:#1F3A6E;display:block}' +
      '.cab th{background:#E8ECF3;color:#1F3A6E;font-size:8pt;text-align:center}.cab th:first-child{text-align:left}.cab th.r{color:#C8102E}' +
      '.crit{width:46%}.crit b{font-size:9pt}.crit i{font-size:7pt;color:#555}.n{text-align:center;font-weight:700;width:4.9%}' +
      '.leg td{text-align:center;font-size:8pt}.lin{border-bottom:1px solid #7F8DA6;height:22px;padding-top:4px}' +
      '.ass td{height:70px;text-align:center;vertical-align:bottom;font-size:8pt;width:33.3%}.ass td.sec{font-size:9.5pt}.ass b{color:#1F3A6E;display:block;border-top:1px solid #8A93A6;margin:0 14px;padding-top:3px}' +
      '.rod{text-align:center;color:#7F8DA6;font-size:7pt;font-style:italic;margin-top:6px}s{color:#555}' +
      '@media screen{body{max-width:190mm;margin:10mm auto}.bar{display:flex;gap:8px;margin-bottom:10px}.bar button{padding:8px 14px;font-size:14px}}@media print{.bar{display:none}}</style></head><body>' +
      '<div class="bar"><button onclick="window.print()">Imprimir / salvar em PDF</button><button onclick="window.close()">Fechar</button></div>' +
      '<div class="topo"><img src="icons/ficha-logo.png" alt="Master\'s Engenharia"><div class="tt"><b>FICHA DE AVALIAÇÃO</b><span>PERÍODO DE EXPERIÊNCIA</span></div></div>' +
      '<table><tr><td class="sec" colspan="3">1. DADOS DO FUNCIONÁRIO</td></tr>' +
      '<tr><td colspan="2"><span class="lb">NOME</span>' + esc(f.funcionario_nome) + '</td><td><span class="lb">FUNÇÃO</span>' + esc(f.funcao || '') + '</td></tr>' +
      '<tr><td><span class="lb">DATA DE ADMISSÃO</span>' + esc(dataBR(f.admissao)) + '</td><td><span class="lb">VENCIMENTO DA EXPERIÊNCIA</span>' + (riscar ? '<s>' + esc(dataBR(f.vencimento1)) + '</s>' : esc(dataBR(f.vencimento1))) +
      '</td><td><span class="lb">PRORROGAÇÃO</span>' + esc(dataBR(f.vencimento2)) + '</td></tr></table>' +
      '<table class="cab"><tr><td class="sec" colspan="12">2. CRITÉRIOS DE AVALIAÇÃO&nbsp; (marque com X a nota de 0 a 10)</td></tr><tr><th>CRITÉRIO</th>' +
      [0,1,2,3,4,5,6,7,8,9,10].map(function (v) { return '<th' + (v <= 4 ? ' class="r"' : '') + '>' + v + '</th>'; }).join('') + '</tr>' + linhasCrit + '</table>' +
      '<table class="leg"><tr><td><b style="color:#C8102E">0 a 4:</b> Insatisfatório</td><td><b style="color:#B7791F">5 a 6:</b> Regular</td><td><b style="color:#1F3A6E">7 a 8:</b> Bom</td><td><b style="color:#1E7B34">9 a 10:</b> Ótimo</td></tr></table>' +
      '<table><tr><td class="sec" colspan="2">3. RESULTADO DA AVALIAÇÃO</td></tr><tr><td style="width:34%"><span class="lb">MÉDIA FINAL (soma das notas ÷ 7)</span>' +
      (f.media != null ? '<b>' + Number(f.media).toFixed(2).replace('.', ',') + '</b>' : '_____________') + '</td><td><span class="lb">PARECER</span><b>(' + x('EFETIVAR') + ') Efetivar &nbsp;&nbsp;&nbsp;&nbsp; (' + x('PRORROGAR') +
      ') Prorrogar experiência &nbsp;&nbsp;&nbsp;&nbsp; (' + x('DESLIGAR') + ') Desligar</b></td></tr></table>' +
      '<table><tr><td class="sec">4. OBSERVAÇÕES</td></tr><tr><td style="border:0;padding:0">' + obsLinhas + '</td></tr></table>' +
      '<table class="ass"><tr><td class="sec" colspan="3" style="height:auto;text-align:left;vertical-align:top">5. ASSINATURAS</td></tr><tr>' +
      '<td><b>Avaliador (Líder / Encarregado)</b>' + (f.avaliador_nome ? esc(f.avaliador_nome) + '<br>' : '') + 'Data: ____/____/________</td>' +
      '<td><b>Gestor / Direção</b>Data: ____/____/________</td><td><b>Funcionário (ciência)</b>Data: ____/____/________</td></tr></table>' +
      '<div class="rod">Master\'s Engenharia, Instalações e Projetos Ltda.&nbsp; •&nbsp; Documento para arquivo na pasta funcional do colaborador (RH) · Ficha nº ' + esc(f.numero) + '</div>' +
      '<script>window.onload=function(){setTimeout(function(){window.print();},300);};<\/script></body></html>';
    var w = window.open('', '_blank');
    if (!w) { toast('O navegador bloqueou a janela de impressão. Permita pop-ups para este site.', 'er'); return; }
    w.document.open(); w.document.write(html.replace('src="icons/', 'src="' + location.href.replace(/[#?].*$/, '').replace(/[^/]*$/, '') + 'icons/')); w.document.close();
  }

  /* ================= PÁGINA: TRANSFERÊNCIAS ================= */
  async function pgTransferencias(c) {
    var base = await carregarBase(), podeLancar = pode('transferencias.lancar');
    var mapaO = {}, mapaF = {}; base.obras.forEach(function (o) { mapaO[o.id] = o; }); base.funcionarios.forEach(function (f) { mapaF[f.id] = f; });
    var tabela = el('div', { class: 'tw' }), form = el('div', { class: 'card', hidden: !podeLancar });
    limpar(c);
    c.appendChild(el('h1', { class: 'tit', text: 'Transferências entre obras' }));
    if (podeLancar) {
      var fS = selecao([['', 'Funcionário']].concat(base.funcionarios.filter(function (f) { return f.situacao === 'ativo'; }).map(function (f) { return [f.id, f.nome]; })), '');
      var dS = selecao([['', 'Obra de destino']].concat(base.obras.filter(function (o) { return o.situacao === 'ativa'; }).map(function (o) { return [o.id, nomeObra(o)]; })), '');
      var dt = el('input', { type: 'date', value: hojeISO() }), ob = el('input', { placeholder: 'Observação (opcional)' }), b = el('button', { type: 'button', class: 'btn', text: 'Registrar transferência' });
      form.appendChild(el('div', { class: 'form' }, [el('label', {}, ['Funcionário', fS]), el('label', {}, ['Destino', dS]), el('label', {}, ['Data', dt]), el('label', {}, ['Observação', ob])]));
      form.appendChild(el('div', { style: 'margin-top:12px' }, [b]));
      b.onclick = async function () {
        if (!fS.value || !dS.value) { toast('Selecione o funcionário e a obra de destino.', 'er'); return; }
        b.disabled = true;
        try { await rpc('registrar_transferencia', { p_funcionario: fS.value, p_destino: dS.value, p_data: dt.value, p_observacao: ob.value, p_client_uuid: novoId() }); toast('Transferência registrada como pendente.', 'ok'); ob.value = ''; await carregar(); }
        catch (e) { toast(erroTexto(e), 'er'); } finally { b.disabled = false; }
      };
    }
    c.appendChild(form); c.appendChild(el('section', { class: 'card' }, [tabela]));
    async function carregar() {
      var t = await consulta(sb.from('transferencias').select('id,funcionario_id,origem_obra_id,destino_obra_id,data,situacao,observacao,motivo_cancelamento').order('data', { ascending: false }).limit(200));
      var tb = el('tbody');
      t.forEach(function (x) {
        var acoes = el('div', { class: 'acoes' });
        if (podeLancar && x.situacao === 'pendente') {
          acoes.appendChild(el('button', { type: 'button', class: 'btn min', text: 'Confirmar chegada', onclick: async function () { try { await rpc('confirmar_transferencia', { p_id: x.id }); toast('Transferência confirmada. Lotação atualizada.', 'ok'); carregar(); } catch (e) { toast(erroTexto(e), 'er'); } } }));
          acoes.appendChild(el('button', { type: 'button', class: 'btn perigo min', text: 'Cancelar', onclick: async function () { var m = prompt('Motivo do cancelamento:'); if (!m) return; try { await rpc('cancelar_transferencia', { p_id: x.id, p_motivo: m }); carregar(); } catch (e) { toast(erroTexto(e), 'er'); } } }));
        }
        tb.appendChild(el('tr', {}, [el('td', { text: dataBR(x.data) }), el('td', { text: (mapaF[x.funcionario_id] || {}).nome || '' }), el('td', { text: x.origem_obra_id ? nomeObra(mapaO[x.origem_obra_id]) : '—' }), el('td', { text: nomeObra(mapaO[x.destino_obra_id]) }),
          el('td', {}, [el('span', { class: 'selo ' + (x.situacao === 'confirmada' ? 'ok' : x.situacao === 'cancelada' ? 'ne' : 'av'), text: x.situacao })]), el('td', {}, [acoes])]));
      });
      limpar(tabela);
      if (!t.length) tabela.appendChild(el('p', { class: 'nota', text: 'Nenhuma transferência registrada.' }));
      else tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Data', 'Funcionário', 'Origem', 'Destino', 'Situação', ''].map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    S.recarregarTransf = function () { carregar().catch(function () { /* mantém */ }); };
    await carregar();
  }

  /* ================= PÁGINA: RELATÓRIOS ================= */
  // Excel/PDF gerados pelo exportador OFICIAL (modelo oficial da Masters, mesmo do sistema atual),
  // a partir dos dados do Supabase. Função de servidor "exportar" confere login e permissão.
  async function pgRelatorios(c) {
    var base = await carregarBase(), podeExportar = pode('relatorios.exportar');
    var hoje = hojeISO(), ini = hoje.slice(0, 8) + '01';
    var dIni = el('input', { type: 'date', value: ini, max: hoje }), dFim = el('input', { type: 'date', value: hoje, max: hoje });
    var obra = selecao([['', 'Todas as obras']].concat(base.obras.filter(function (o) { return o.situacao !== 'inativa'; }).map(function (o) { return [o.id, nomeObra(o)]; })), '');
    var msg = el('p', { class: 'msg', hidden: true });
    var bExcel = el('button', { type: 'button', class: 'btn', text: 'Exportar Excel' }), bPdf = el('button', { type: 'button', class: 'btn sec', text: 'Exportar PDF' });
    limpar(c);
    c.appendChild(el('h1', { class: 'tit', text: 'Relatórios e exportações' }));
    var card = el('section', { class: 'card', style: 'display:grid;gap:12px' }, [
      el('h2', { text: 'Controle de efetivo diário — modelo oficial' }),
      el('p', { class: 'nota', text: 'Mesmo arquivo do sistema atual (modelo oficial da Masters, com o TOTAL GERAL e os meses corrigidos). Somente funcionários ativos. Período de até 31 dias.' }),
      el('div', { class: 'form' }, [el('label', {}, ['Data inicial', dIni]), el('label', {}, ['Data final', dFim]), el('label', {}, ['Obra', obra])]),
      el('div', { class: 'acoes' }, [bExcel, bPdf]), msg
    ]);
    c.appendChild(card);
    if (!podeExportar) { bExcel.disabled = bPdf.disabled = true; mostrar('Seu perfil pode ver relatórios, mas não exportar. Peça a permissão "relatorios.exportar" ao administrador.', 'av'); }
    function mostrar(t, tipo) { msg.hidden = !t; msg.className = 'msg ' + (tipo || ''); msg.textContent = t || ''; }
    async function exportar(formato) {
      var a = dIni.value, b = dFim.value;
      if (!a || !b || a > b) return mostrar('Informe um período válido (a data inicial não pode ser depois da final).', 'er');
      if ((new Date(b) - new Date(a)) / 86400000 > 30) return mostrar('Selecione no máximo 31 dias.', 'er');
      if (!navigator.onLine) return mostrar('Sem internet: a exportação precisa de conexão.', 'er');
      bExcel.disabled = bPdf.disabled = true;
      mostrar('Gerando o arquivo no modelo oficial… pode levar até 1 minuto.', 'av');
      try {
        var r = await sb.functions.invoke('exportar', { body: { formato: formato, dataInicio: a, dataFim: b, obraId: obra.value } });
        var d = r.data;
        if (r.error) { try { d = await r.error.context.json(); } catch (x) { d = null; } }
        if (!d || !d.ok) throw new Error((d && d.mensagem) || 'Falha na exportação.');
        var bin = atob(d.base64), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var url = URL.createObjectURL(new Blob([bytes], { type: d.mime || 'application/octet-stream' }));
        var lk = el('a', { href: url, download: d.nome }); document.body.appendChild(lk); lk.click(); lk.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        mostrar('Pronto: ' + d.nome + ' (' + (d.resumo && d.resumo.obras) + ' obra(s), ' + (d.resumo && d.resumo.registros) + ' registro(s)). Se o download não abriu, toque de novo.', 'ok');
      } catch (e) { mostrar(erroTexto(e), 'er'); }
      finally { bExcel.disabled = bPdf.disabled = !podeExportar; }
    }
    bExcel.onclick = function () { exportar('EXCEL'); };
    bPdf.onclick = function () { exportar('PDF'); };
  }

  /* ================= PÁGINA: USUÁRIOS ================= */
  async function pgUsuarios(c) {
    var perfis = await consulta(sb.from('perfis').select('codigo,nome').order('nome'));
    var todasPerms = (await consulta(sb.from('permissoes').select('codigo,modulo,descricao').order('codigo'))).filter(function (p) { return !/^equipes\./.test(p.codigo); });
    var ppTodas = await consulta(sb.from('perfil_permissoes').select('perfil_codigo,permissao_codigo'));
    function padraoPerfil(perfil, cod) { return ppTodas.some(function (x) { return x.perfil_codigo === perfil && x.permissao_codigo === cod; }); }
    var AREAS = [['rh', 'Módulo RH (entrada)'], ['dashboard', 'Início (painel)'], ['efetivo', 'Efetivo diário'], ['funcionarios', 'Funcionários'], ['obras', 'Obras'], ['empresas', 'Empresas'], ['contratos', 'Contratos de trabalho'],
      ['fichas', 'Fichas de avaliação'], ['transferencias', 'Transferências'], ['relatorios', 'Relatórios'], ['sesmt', 'Módulo SESMT (entrada e funcionalidades)'], ['aso', 'ASO (situação, sem dados médicos)'], ['integracao', 'Integrações (situação por obra)'], ['liberacoes', 'Liberações (portaria)'], ['usuarios', 'Usuários e acessos'], ['auditoria', 'Auditoria'], ['config', 'Configurações e backup']];
    var tabela = el('div', { class: 'tw' }), form = el('div', { class: 'card', hidden: true }), codigoBox = el('div');
    var novo = el('button', { type: 'button', class: 'btn', text: 'Novo usuário' });
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'Usuários e acessos' }), novo]));
    c.appendChild(el('p', { class: 'nota', text: 'O ADM não define a senha de ninguém. Conta nova fica Pendente e a própria pessoa cria a senha em "Primeiro acesso". Para recuperação, gere um código (válido por 72 h). Usuários não são apagados, só desativados; sempre resta ao menos um ADM ativo.' }));
    c.appendChild(form); c.appendChild(codigoBox); c.appendChild(el('section', { class: 'card' }, [tabela]));
    function abrirForm(u) {
      limpar(form); form.hidden = false;
      var nome = el('input', { value: u ? u.nome : '', maxlength: '80' }), login = el('input', { value: u ? u.usuario : '', maxlength: '30', autocapitalize: 'none' });
      if (u) login.disabled = true;
      var perfil = selecao(perfis.filter(function (p) { return p.codigo !== 'GESTOR' || (u && u.perfil === 'GESTOR'); }).map(function (p) { return [p.codigo, p.nome]; }), u ? u.perfil : 'USUARIO');
      var msg = el('p', { class: 'msg er', hidden: true }), salvar = el('button', { type: 'button', class: 'btn', text: 'Salvar' });
      var flags = {}, overrides = {}, painelFlags = el('div');
      async function montarFlags() {
        limpar(painelFlags);
        if (!u) { painelFlags.appendChild(el('p', { class: 'nota', text: 'Depois de cadastrar, edite o usuário para ajustar os acessos individuais.' })); return; }
        if (perfil.value === 'ADM') { painelFlags.appendChild(el('p', { class: 'nota', text: 'Perfil ADM: acesso completo a todos os módulos (não ajustável, para evitar bloqueio do sistema).' })); return; }
        painelFlags.appendChild(el('h2', { text: 'Acessos deste usuário', style: 'font-size:16px;margin:14px 0 4px' }));
        painelFlags.appendChild(el('p', { class: 'nota', text: 'Marcado = liberado. Começa pelo padrão do perfil escolhido; o que você mudar fica como exceção só deste usuário (indicada ao lado). Vale também no banco de dados, não só no menu.' }));
        var grade = el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;margin-top:8px' });
        AREAS.forEach(function (a) {
          var ps = todasPerms.filter(function (p) { return p.codigo.split('.')[0] === a[0]; }); if (!ps.length) return;
          var box = el('fieldset', { style: 'border:1px solid var(--bd);border-radius:10px;padding:8px 10px' }, [el('legend', { text: a[1], style: 'font-weight:600;padding:0 4px' })]);
          ps.forEach(function (p) {
            var pad = padraoPerfil(perfil.value, p.codigo), ef = overrides.hasOwnProperty(p.codigo) ? overrides[p.codigo] : pad;
            var chk = el('input', { type: 'checkbox' }); chk.checked = ef; flags[p.codigo] = chk;
            var tag = el('span', { class: 'nota', style: 'font-size:11px' });
            function marca() { var pd = padraoPerfil(perfil.value, p.codigo); tag.textContent = chk.checked === pd ? '' : (chk.checked ? ' · liberado só para ele' : ' · bloqueado só para ele'); tag.style.color = chk.checked === pd ? '' : 'var(--av)'; }
            if (u.id === S.usuario.id && p.codigo === 'usuarios.gerenciar') chk.disabled = true;
            chk.onchange = function () {
              var mod = p.codigo.split('.')[0];
              if (chk.checked && flags[mod + '.ver'] && !flags[mod + '.ver'].checked) { flags[mod + '.ver'].checked = true; flags[mod + '.ver'].onchange(); }
              var porta = p.modulo === 'RH' ? 'rh.acessar' : p.modulo === 'SESMT' ? 'sesmt.ver' : null;   // ação de um módulo exige a entrada do módulo
              if (chk.checked && porta && porta !== p.codigo && flags[porta] && !flags[porta].checked) { flags[porta].checked = true; flags[porta].onchange(); }
              if (!chk.checked && /\.ver$/.test(p.codigo)) Object.keys(flags).forEach(function (k) { if (k !== p.codigo && k.split('.')[0] === mod && flags[k].checked) { flags[k].checked = false; flags[k].onchange(); } });
              marca();
            };
            marca();
            box.appendChild(el('label', { style: 'display:flex;flex-direction:row;align-items:flex-start;gap:8px;font-weight:400;margin:4px 0' }, [chk, el('span', {}, [document.createTextNode(p.descricao), tag])]));
          });
          grade.appendChild(box);
        });
        painelFlags.appendChild(grade);
      }
      if (u) consulta(sb.from('usuario_permissoes').select('permissao_codigo,concedida').eq('usuario_id', u.id))
        .then(function (l) { l.forEach(function (x) { overrides[x.permissao_codigo] = x.concedida; }); montarFlags(); }).catch(function (e) { painelFlags.appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); });
      else montarFlags();
      perfil.onchange = function () { overrides = {}; montarFlags(); };
      form.appendChild(el('div', { class: 'form' }, [el('label', {}, ['Nome completo', nome]), el('label', {}, ['Nome de usuário', login]), el('label', {}, ['Perfil', perfil])]));
      form.appendChild(painelFlags);
      form.appendChild(el('div', { class: 'acoes', style: 'margin-top:12px' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { form.hidden = true; } })])); form.appendChild(msg);
      salvar.onclick = async function () {
        salvar.disabled = true;
        try {
          if (u) {
            await consulta(sb.from('usuarios').update({ nome: nome.value.trim(), perfil_codigo: perfil.value }).eq('id', u.id));
            if (perfil.value !== 'ADM' && Object.keys(flags).length) {
              var excecoes = [], padrao = [];
              Object.keys(flags).forEach(function (cod) { if (flags[cod].checked === padraoPerfil(perfil.value, cod)) padrao.push(cod); else excecoes.push({ usuario_id: u.id, permissao_codigo: cod, concedida: flags[cod].checked }); });
              if (excecoes.length) await consulta(sb.from('usuario_permissoes').upsert(excecoes));
              if (padrao.length) await consulta(sb.from('usuario_permissoes').delete().eq('usuario_id', u.id).in('permissao_codigo', padrao));
            }
            toast('Usuário e acessos salvos.', 'ok');
          }
          else { await rpc('admin_criar_usuario', { p_nome: nome.value, p_login: login.value, p_perfil: perfil.value }); alert('Usuário cadastrado. Envie o link do aplicativo e o nome de usuário ao colega: ele deve tocar em "Primeiro acesso / criar minha senha".'); }
          form.hidden = true; carregar();
        } catch (e) { msg.hidden = false; msg.textContent = erroTexto(e); } finally { salvar.disabled = false; }
      };
    }
    async function carregar() {
      var l = await rpc('admin_listar_usuarios'), tb = el('tbody');
      l.forEach(function (u) {
        var acoes = el('div', { class: 'acoes' });
        acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Editar', onclick: function () { abrirForm(u); } }));
        if (u.situacao !== 'Inativo') acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Gerar código de recuperação', onclick: async function () {
          if (!confirm('Gerar um código de recuperação para ' + u.nome + '? A senha atual continua valendo até a pessoa criar outra.')) return;
          try {
            var r = await rpc('admin_gerar_codigo', { p_usuario_id: u.id });
            limpar(codigoBox).appendChild(el('section', { class: 'card', style: 'display:grid;gap:8px;border:1px solid var(--azul)' }, [
              el('h2', { text: 'Código para ' + r.nome }), el('p', { class: 'nota', text: 'Envie ao usuário. Ele abre "Esqueci minha senha", informa o usuário e o código e cria a nova senha. Validade: 72 horas. Este código não será mostrado de novo.' }),
              el('p', { style: 'font-family:monospace;font-size:16px;word-break:break-all;background:var(--card2);padding:10px;border-radius:8px', text: 'Usuário: ' + r.usuario + '\nCódigo: ' + r.codigo }),
              el('button', { type: 'button', class: 'btn sec min', text: 'Copiar', onclick: function () { try { navigator.clipboard.writeText('Usuário: ' + r.usuario + '\nCódigo: ' + r.codigo); toast('Copiado.', 'ok'); } catch (e) { toast('Copie manualmente.', 'av'); } } }),
              el('button', { type: 'button', class: 'btn sec min', text: 'Fechar', onclick: function () { limpar(codigoBox); } })]));
            carregar();
          } catch (e) { toast(erroTexto(e), 'er'); }
        } }));
        var ativo = u.situacao !== 'Inativo';
        acoes.appendChild(el('button', { type: 'button', class: 'btn min ' + (ativo ? 'perigo' : 'sec'), text: ativo ? 'Desativar' : 'Ativar', onclick: async function () {
          if (!confirm((ativo ? 'Desativar' : 'Ativar') + ' o acesso de ' + u.nome + '?')) return;
          try { await consulta(sb.from('usuarios').update({ ativo: !ativo }).eq('id', u.id)); carregar(); } catch (e) { toast(erroTexto(e), 'er'); }
        } }));
        var cls = { 'Ativo': 'ok', 'Inativo': 'ne', 'Pendente': 'av', 'Aguardando migração': 'av', 'Recuperação pendente': 'av' }[u.situacao] || 'ne';
        tb.appendChild(el('tr', {}, [el('td', { text: u.nome }), el('td', { text: u.usuario }), el('td', { text: u.perfil_nome }), el('td', {}, [el('span', { class: 'selo ' + cls, text: u.situacao })]), el('td', { text: dataHoraBR(u.ultimo_acesso) }), el('td', {}, [acoes])]));
      });
      limpar(tabela).appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, ['Nome', 'Usuário', 'Perfil', 'Situação', 'Último acesso', ''].map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    novo.onclick = function () { abrirForm(null); };
    await carregar();
  }

  /* ================= PÁGINA: CONFIGURAÇÕES ================= */
  async function pgConfig(c) {
    limpar(c);
    c.appendChild(el('h1', { class: 'tit', text: 'Configurações' }));
    var filaBox = el('div', { style: 'display:grid;gap:8px' });
    c.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'Apontamentos feitos sem internet neste aparelho' }), filaBox]));
    c.appendChild(el('section', { class: 'card', style: 'display:grid;gap:6px' }, [el('h2', { text: 'Sobre' }),
      el('p', { class: 'nota', text: 'Efetivo Diário — Masters · versão ' + CFG.versao + ' · usuário ' + S.usuario.usuario + ' (' + S.usuario.perfilNome + ')' }),
      el('p', { class: 'nota', text: 'Backup automático e exportações: em implantação (etapa 7). O sistema atual segue oficial durante o período em paralelo.' })]));
    async function pintarFila() {
      var l = await atualizarSeloFila(); limpar(filaBox);
      if (!l.length) { filaBox.appendChild(el('p', { class: 'msg ok', text: 'Tudo sincronizado.' })); return; }
      l.forEach(function (it) {
        filaBox.appendChild(el('div', { class: 'card', style: 'display:grid;gap:6px' }, [
          el('b', { text: (it.obra_nome || '') + ' — ' + dataBR(it.data) + ' · ' + it.itens.length + ' funcionário(s)' }),
          el('span', { class: 'nota', text: 'Feito em ' + dataHoraBR(it.criado_em) + (it.erro ? '' : ' · aguardando envio') }),
          it.erro ? el('p', { class: 'msg er', text: 'Não foi aceito pelo servidor: ' + it.erro }) : null,
          it.erro ? el('button', { type: 'button', class: 'btn perigo min', text: 'Descartar este apontamento', onclick: async function () { if (confirm('Descartar? Ele não será enviado.')) { await filaRemover(it.id); pintarFila(); } } }) : null
        ]));
      });
      filaBox.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Enviar agora', onclick: async function () { await sincronizarFila(); pintarFila(); } }));
    }
    await pintarFila();
  }

  /* ================= SESMT (etapa 5) ================= */
  /* ================= SESMT: LIBERAÇÕES (relação mensal para a portaria do cliente) ================= */
  var MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  var CAMPOS_LIB = [['ordem', 'Nº'], ['nome', 'Nome completo'], ['matricula', 'Matrícula'], ['cpf', 'CPF'], ['rg', 'RG'], ['funcao', 'Função'], ['admissao', 'Admissão'],
    ['empresa', 'Empresa de vínculo'], ['empresa_cnpj', 'CNPJ da empresa'], ['obra', 'Obra'], ['cliente', 'Cliente'], ['tipos', 'Integrações'], ['integracao_data', 'Data da integração'],
    ['integracao_validade', 'Validade da integração'], ['situacao', 'Situação']];
  function carregarLib(url, global) {
    if (window[global]) return Promise.resolve(window[global]);
    return new Promise(function (ok, ko) { var s = document.createElement('script'); s.src = url; s.onload = function () { window[global] ? ok(window[global]) : ko(new Error('Biblioteca não carregou.')); }; s.onerror = function () { ko(new Error('Sem internet para gerar o arquivo. Tente novamente conectado.')); }; document.head.appendChild(s); });
  }
  function valorLib(a, campo, i, rel) {
    if (campo === 'ordem') return i + 1;
    if (campo === 'obra') return rel.obra ? rel.obra.nome : '';
    if (campo === 'cliente') return rel.cliente;
    if (campo === 'admissao' || campo === 'integracao_data' || campo === 'integracao_validade') return a[campo] ? dataBR(a[campo]) : (campo === 'integracao_validade' ? 'Sem validade' : '');
    return a[campo] == null ? '' : String(a[campo]);
  }
  function nomeArqLib(rel, ext) { return ('Liberacao_' + rel.cliente + '_' + (rel.obra ? rel.obra.nome : '') + '_' + rel.ano + '-' + String(rel.mes).padStart(2, '0') + '_v' + rel.versao).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.' + ext; }
  function baixar(blob, nome) { var u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = nome; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(u); a.remove(); }, 1000); }
  async function exportarLiberacao(relId, formato) {
    var rel = await rpc('liberacao_exportar', { p_relatorio: relId, p_formato: formato });   // o banco confere a permissão do formato e registra a exportação
    var mod = rel.modelo || {}, cols = (mod.colunas || []).length ? mod.colunas : CAMPOS_LIB.slice(0, 6).map(function (c) { return { campo: c[0], titulo: c[1] }; });
    var ref = MESES[rel.mes - 1] + '/' + rel.ano, emis = dataHoraBR(rel.emitido_em), linhas = rel.aptos.map(function (a, i) { return cols.map(function (c) { return valorLib(a, c.campo, i, rel); }); });
    var info = [['Cliente', rel.cliente], ['Obra', (rel.obra.codigo ? rel.obra.codigo + ' — ' : '') + rel.obra.nome], ['Mês de referência', ref], ['Emissão', emis + ' (integrações conferidas em ' + dataBR(rel.data_referencia_validade) + ')'], ['Responsável', rel.emitido_por_nome || ''], ['Versão', String(rel.versao)], ['Total de funcionários', String(rel.aptos.length)]];
    if (formato === 'EXCEL') {
      var EJ = await carregarLib('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js', 'ExcelJS');
      var wb = new EJ.Workbook(); wb.creator = 'Efetivo Diário — Masters'; var ws = wb.addWorksheet('Liberação', { pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
      var n = cols.length, borda = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
      ws.mergeCells(1, 1, 1, n); var t = ws.getCell(1, 1); t.value = mod.titulo || 'RELAÇÃO DE FUNCIONÁRIOS PARA LIBERAÇÃO DE ACESSO'; t.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } }; t.alignment = { horizontal: 'center', vertical: 'middle' }; t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1530' } }; ws.getRow(1).height = 26;
      ws.mergeCells(2, 1, 2, n); ws.getCell(2, 1).value = 'MASTERS ENGENHARIA'; ws.getCell(2, 1).font = { bold: true, size: 11 }; ws.getCell(2, 1).alignment = { horizontal: 'center' };
      info.forEach(function (k, i) { var r = 3 + i; ws.getCell(r, 1).value = k[0] + ':'; ws.getCell(r, 1).font = { bold: true }; if (n > 2) ws.mergeCells(r, 2, r, n); ws.getCell(r, 2).value = k[1]; });
      var h = 3 + info.length + 1;
      cols.forEach(function (c, j) { var ce = ws.getCell(h, j + 1); ce.value = c.titulo; ce.font = { bold: true, color: { argb: 'FFFFFFFF' } }; ce.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2459E0' } }; ce.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; ce.border = borda; });
      ws.getRow(h).height = 22;
      linhas.forEach(function (l, i) { l.forEach(function (v, j) { var ce = ws.getCell(h + 1 + i, j + 1); ce.value = v; ce.border = borda; ce.alignment = { vertical: 'middle', horizontal: cols[j].campo === 'nome' || cols[j].campo === 'empresa' || cols[j].campo === 'funcao' ? 'left' : 'center' };
        if (i % 2) ce.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F6FA' } }; }); });
      cols.forEach(function (c, j) { var w = Math.max(String(c.titulo).length, 6); linhas.forEach(function (l) { w = Math.max(w, String(l[j]).length); }); ws.getColumn(j + 1).width = Math.min(50, w + 3); });
      if (n >= 1 && ws.getColumn(1).width < 16) ws.getColumn(1).width = 16;
      var rod = h + linhas.length + 2; ws.mergeCells(rod, 1, rod, n); ws.getCell(rod, 1).value = 'Relação gerada pelo Efetivo Diário (Masters Engenharia). Somente funcionários com integração válida nesta obra na data de emissão.'; ws.getCell(rod, 1).font = { italic: true, size: 9, color: { argb: 'FF5A6480' } };
      ws.views = [{ state: 'frozen', ySplit: h }];
      var buf = await wb.xlsx.writeBuffer(); baixar(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), nomeArqLib(rel, 'xlsx'));
    } else {
      await carregarLib('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js', 'jspdf');
      if (!window.jspdf.jsPDF.API.autoTable) await new Promise(function (ok, ko) { var s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js'; s.onload = ok; s.onerror = function () { ko(new Error('Sem internet para gerar o PDF.')); }; document.head.appendChild(s); });
      var doc = new window.jspdf.jsPDF({ orientation: cols.length > 6 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' }), L = doc.internal.pageSize.getWidth();
      try { var img = await fetch('icons/logo-masters.png').then(function (r) { return r.blob(); }).then(function (b) { return new Promise(function (ok) { var fr = new FileReader(); fr.onload = function () { ok(fr.result); }; fr.readAsDataURL(b); }); }); doc.addImage(img, 'PNG', 14, 10, 42, 13); } catch (e) { /* sem logo */ }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(11, 21, 48); doc.text(mod.titulo || 'RELAÇÃO DE FUNCIONÁRIOS PARA LIBERAÇÃO DE ACESSO', L - 14, 15, { align: 'right', maxWidth: L - 80 });
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(60, 70, 112);
      var y = 30; info.forEach(function (k) { doc.setFont('helvetica', 'bold'); doc.text(k[0] + ':', 14, y); doc.setFont('helvetica', 'normal'); doc.text(String(k[1]), 58, y); y += 5; });
      doc.autoTable({ startY: y + 2, head: [cols.map(function (c) { return c.titulo; })], body: linhas, theme: 'grid', styles: { fontSize: 9, cellPadding: 2, textColor: [15, 26, 51] },
        headStyles: { fillColor: [11, 21, 48], textColor: 255, fontStyle: 'bold', halign: 'center' }, alternateRowStyles: { fillColor: [244, 246, 250] }, margin: { left: 14, right: 14, bottom: 18 },
        didDrawPage: function () { var p = doc.internal.getNumberOfPages(); doc.setFontSize(8); doc.setTextColor(90, 100, 128);
          doc.text('Efetivo Diário — Masters Engenharia · ' + rel.cliente + ' · ' + ref + ' · versão ' + rel.versao, 14, doc.internal.pageSize.getHeight() - 8);
          doc.text('Página ' + p + ' de {total}', L - 14, doc.internal.pageSize.getHeight() - 8, { align: 'right' }); } });
      if (typeof doc.putTotalPages === 'function') doc.putTotalPages('{total}');
      var yf = doc.lastAutoTable.finalY + 10; if (yf > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); yf = 20; }
      doc.setFontSize(9); doc.text('Somente funcionários com integração válida nesta obra na data de emissão.', 14, yf);
      doc.text('Emitido por ' + (rel.emitido_por_nome || '') + ' em ' + emis + '.', 14, yf + 5);
      baixar(doc.output('blob'), nomeArqLib(rel, 'pdf'));
    }
  }
  async function pgLiberacoes(c) {
    if (!pode('liberacoes.ver')) { limpar(c).appendChild(el('p', { class: 'msg er', text: 'Seu usuário não tem acesso a Liberações.' })); return; }
    var base = await carregarBase(true), obras = base.obras.filter(function (o) { return o.situacao === 'ativa'; });
    function cliDe(o) { return String((o.cliente && o.cliente.trim()) || o.nome).toUpperCase(); }
    var clis = []; obras.forEach(function (o) { var k = cliDe(o); if (clis.indexOf(k) < 0) clis.push(k); }); clis.sort();
    var hoje = new Date(), cli = selecao([['', 'Todos os clientes']].concat(clis.map(function (k) { return [k, k]; })), S.libCli || (clis.filter(function (k) { return /FLEX/.test(k); })[0] || ''));
    var obra = el('select'), mes = selecao(MESES.map(function (m, i) { return [i + 1, m]; }), S.libMes || hoje.getMonth() + 1), ano = el('input', { type: 'number', min: '2020', max: '2100', value: String(S.libAno || hoje.getFullYear()), style: 'max-width:110px' });
    function pintarObras() { var at = obra.value || S.libObra || ''; limpar(obra); obra.appendChild(el('option', { value: '', text: '— escolha a obra —' }));
      obras.filter(function (o) { return !cli.value || cliDe(o) === cli.value; }).forEach(function (o) { var op = el('option', { value: o.id, text: nomeObra(o) }); if (o.id === at) op.selected = true; obra.appendChild(op); });
      if (!obra.value) { var unica = obra.options.length === 2 ? obra.options[1].value : ''; if (unica) obra.value = unica; } }
    cli.onchange = function () { S.libCli = cli.value; obra.value = ''; pintarObras(); }; pintarObras();
    var bCons = el('button', { type: 'button', class: 'btn', text: 'Consultar' }), res = el('div', { style: 'display:grid;gap:18px' }), hist = el('div'), cfgBox = el('div');
    var bCfg = el('button', { type: 'button', class: 'btn sec', text: 'Modelos por cliente' }); bCfg.hidden = !pode('liberacoes.config');
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('div', {}, [el('h1', { class: 'tit', text: 'Liberações' }), el('p', { class: 'nota', style: 'font-size:15px;margin-top:4px', text: 'Relação mensal para a portaria do cliente. Entra só quem tem integração válida na obra escolhida, conferida na data de emissão.' })]), bCfg]));
    c.appendChild(cfgBox);
    c.appendChild(el('div', { class: 'filtros' }, [el('label', {}, ['Empresa cliente', cli]), el('label', { style: 'flex:1;min-width:220px' }, ['Obra', obra]), el('label', {}, ['Mês de referência', mes]), el('label', {}, ['Ano', ano]), bCons]));
    c.appendChild(res); c.appendChild(hist);
    function tabela(cab, linhas) { var tb = el('tbody'); linhas.forEach(function (l) { tb.appendChild(el('tr', {}, l.map(function (v) { return v instanceof Node ? el('td', {}, [v]) : el('td', { text: v == null ? '' : String(v) }); }))); });
      return el('div', { class: 'tw' }, [el('table', {}, [el('thead', {}, [el('tr', {}, cab.map(function (h) { return el('th', { text: h }); }))]), tb])]); }
    function mostrar(v, rel) {
      limpar(res);
      var k = el('div', { class: 'kpis' });
      [['Aptos para liberação', v.aptos.length, 'color:var(--ok)'], ['Com pendências', v.pendentes.length, v.pendentes.length ? 'color:var(--er)' : ''], ['Integrações conferidas em', dataBR(v.data_validade), 'font-size:24px']].forEach(function (x) { k.appendChild(el('div', { class: 'card kpi' }, [el('small', { text: x[0] }), el('b', { text: String(x[1]), style: x[2] })])); });
      res.appendChild(k);
      res.appendChild(el('p', { class: 'nota', text: 'Cliente: ' + v.obra.cliente + ' · Obra: ' + v.obra.nome + ' · Integrações exigidas nesta obra: ' + ((v.exigidas || []).join(', ') || 'nenhuma configurada') }));
      var acoes = el('div', { class: 'acoes', style: 'align-items:center' });
      if (rel) {
        acoes.appendChild(el('span', { class: 'selo ok', text: 'Versão ' + rel.versao + ' de ' + MESES[rel.mes - 1] + '/' + rel.ano + ' gravada' }));
        if (pode('liberacoes.excel')) acoes.appendChild(el('button', { type: 'button', class: 'btn', text: 'Exportar Excel (.xlsx)', onclick: function () { exp(rel.relatorio_id, 'EXCEL', this); } }));
        if (pode('liberacoes.pdf')) acoes.appendChild(el('button', { type: 'button', class: 'btn sec', text: 'Exportar PDF', onclick: function () { exp(rel.relatorio_id, 'PDF', this); } }));
      } else if (pode('liberacoes.gerar')) {
        acoes.appendChild(el('button', { type: 'button', class: 'btn', text: 'Gerar relação de ' + MESES[mes.value - 1] + '/' + ano.value, onclick: async function () {
          if (!v.aptos.length && !confirm('Nenhum funcionário apto nesta obra. Gerar mesmo assim (relação vazia)?')) return;
          this.disabled = true;
          try { var g = await rpc('liberacao_gerar', { p_obra: obra.value, p_ano: Number(ano.value), p_mes: Number(mes.value) }); toast('Relação gerada (versão ' + g.versao + '). Escolha o formato para exportar.', 'ok'); mostrar(g, g); carregarHist(); }
          catch (e) { toast(erroTexto(e), 'er'); this.disabled = false; }
        } }));
        acoes.appendChild(el('span', { class: 'nota', text: 'Gerar grava uma versão; versões anteriores do mesmo mês ficam no histórico.' }));
      }
      res.appendChild(acoes);
      res.appendChild(el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'A) Funcionários aptos para liberação (' + v.aptos.length + ')' }),
        v.aptos.length ? tabela(['Nº', 'Nome completo', 'Matrícula', 'CPF', 'Empresa de vínculo', 'Função', 'Integração', 'Válida até', 'Situação'], v.aptos.map(function (a, i) {
          return [i + 1, a.nome, a.matricula || '', a.cpf || '', a.empresa || 'não definida', a.funcao || '', a.integracao_data ? dataBR(a.integracao_data) : '', a.integracao_validade ? dataBR(a.integracao_validade) : 'sem validade', seloInt('INTEGRADO')]; }))
          : el('p', { class: 'msg av', text: 'Nenhum funcionário com integração válida nesta obra hoje.' })]));
      var pend = el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'B) Pendências para o Coordenador de Segurança (' + v.pendentes.length + ')' }),
        el('p', { class: 'nota', text: 'Não entram na relação de liberados. A pendência só sai daqui quando a integração for regularizada no módulo Integrações.' })]);
      if (!v.pendentes.length) pend.appendChild(el('p', { class: 'msg ok', text: 'Nenhuma pendência nesta obra.' }));
      else {
        var linhasP = [];
        v.pendentes.forEach(function (p) { (p.itens || []).forEach(function (it) { linhasP.push([p.nome, p.empresa || 'não definida', v.obra.nome, it.motivo, it.providencia,
          pode('sesmt.integracao') ? el('button', { type: 'button', class: 'btn sec min', text: 'Regularizar', onclick: function () { S.intBusca = p.nome; S.intFiltro = ''; irPara('integracoes'); } }) : '']); }); });
        pend.appendChild(tabela(['Funcionário', 'Empresa de vínculo', 'Obra', 'Motivo da pendência', 'Providência necessária', ''], linhasP));
      }
      res.appendChild(pend);
    }
    async function exp(id, f, b) { if (b) b.disabled = true; try { await exportarLiberacao(id, f); toast('Arquivo ' + (f === 'EXCEL' ? 'Excel' : 'PDF') + ' gerado.', 'ok'); carregarHist(); } catch (e) { toast(erroTexto(e), 'er'); } finally { if (b) b.disabled = false; } }
    async function consultar() {
      if (!obra.value) { toast('Escolha a obra.', 'er'); return; }
      S.libObra = obra.value; S.libMes = Number(mes.value); S.libAno = Number(ano.value);
      bCons.disabled = true; limpar(res).appendChild(el('p', { class: 'nota', text: 'Consultando integrações…' }));
      try { mostrar(await rpc('liberacao_consultar', { p_obra: obra.value }), null); carregarHist(); } catch (e) { limpar(res).appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); } finally { bCons.disabled = false; }
    }
    async function carregarHist() {
      limpar(hist); if (!pode('liberacoes.historico')) return;
      var q = sb.from('liberacoes_relatorios').select('id,obra_id,cliente,ano,mes,versao,emitido_em,emitido_por_nome,qtd_aptos,qtd_pendentes').order('emitido_em', { ascending: false }).limit(60);
      if (obra.value) q = q.eq('obra_id', obra.value);
      var l = await consulta(q), exps = l.length ? await consulta(sb.from('liberacoes_exportacoes').select('relatorio_id,formato,em,por_nome').in('relatorio_id', l.map(function (x) { return x.id; }))) : [];
      var box = el('section', { class: 'card', style: 'display:grid;gap:10px' }, [el('h2', { text: 'Histórico de relações' + (obra.value ? ' desta obra' : '') })]);
      if (!l.length) box.appendChild(el('p', { class: 'nota', text: 'Nenhuma relação gerada ainda.' }));
      else box.appendChild(tabela(['Cliente', 'Obra', 'Referência', 'Versão', 'Emitida em', 'Por', 'Aptos', 'Pendências', 'Exportações', ''], l.map(function (r) {
        var ex = exps.filter(function (e) { return e.relatorio_id === r.id; }), o = base.obras.filter(function (x) { return x.id === r.obra_id; })[0];
        var ac = el('div', { class: 'acoes' });
        if (pode('liberacoes.excel')) ac.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Excel', onclick: function () { exp(r.id, 'EXCEL', this); } }));
        if (pode('liberacoes.pdf')) ac.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'PDF', onclick: function () { exp(r.id, 'PDF', this); } }));
        return [r.cliente, nomeObra(o), MESES[r.mes - 1] + '/' + r.ano, 'v' + r.versao, dataHoraBR(r.emitido_em), r.emitido_por_nome || '', r.qtd_aptos, r.qtd_pendentes,
          ex.length ? ex.map(function (e) { return e.formato; }).join(', ') : '—', ac]; })));
      hist.appendChild(box);
    }
    bCfg.onclick = async function () {
      limpar(cfgBox);
      var mods = await consulta(sb.from('liberacao_modelos').select('*').order('cliente'));
      var sel = selecao(clis.concat(['PADRAO']).map(function (k) { return [k, k === 'PADRAO' ? 'PADRÃO (clientes sem modelo próprio)' : k]; }), cli.value || 'PADRAO');
      var area = el('div', { style: 'display:grid;gap:10px' });
      var box = el('section', { class: 'card', style: 'display:grid;gap:12px' }, [el('h2', { text: 'Modelo de exportação por cliente' }),
        el('p', { class: 'nota', text: 'Escolha as colunas, a ordem e o título de cada uma. Vale para Excel e PDF. Relações já geradas mantêm o modelo da época.' }), el('label', { style: 'max-width:420px' }, ['Cliente', sel]), area,
        el('button', { type: 'button', class: 'btn sec', text: 'Fechar', style: 'justify-self:start', onclick: function () { limpar(cfgBox); } })]);
      function pintar() {
        limpar(area);
        var m = mods.filter(function (x) { return x.cliente === sel.value; })[0], base0 = m || mods.filter(function (x) { return x.cliente === 'PADRAO'; })[0] || { titulo: '', colunas: [] };
        var tit = el('input', { value: base0.titulo || '' }), lista = (base0.colunas || []).map(function (c) { return { campo: c.campo, titulo: c.titulo }; });
        CAMPOS_LIB.forEach(function (c) { if (!lista.some(function (x) { return x.campo === c[0]; })) lista.push({ campo: c[0], titulo: c[1].toUpperCase(), fora: true }); });
        lista.forEach(function (x) { x.on = !x.fora; });
        var ul = el('div', { style: 'display:grid;gap:6px' });
        function desenha() { limpar(ul); lista.forEach(function (x, i) {
          var ck = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' }); ck.checked = x.on; ck.onchange = function () { x.on = ck.checked; };
          var t = el('input', { value: x.titulo, style: 'max-width:320px' }); t.oninput = function () { x.titulo = t.value; };
          var rot = (CAMPOS_LIB.filter(function (c) { return c[0] === x.campo; })[0] || [0, x.campo])[1];
          ul.appendChild(el('div', { class: 'acoes', style: 'align-items:center;flex-wrap:nowrap' }, [ck, el('span', { text: rot, style: 'min-width:170px;font-size:14px' }), t,
            el('button', { type: 'button', class: 'btn sec min', text: '↑', 'aria-label': 'Subir ' + rot, onclick: function () { if (i) { lista.splice(i - 1, 0, lista.splice(i, 1)[0]); desenha(); } } }),
            el('button', { type: 'button', class: 'btn sec min', text: '↓', 'aria-label': 'Descer ' + rot, onclick: function () { if (i < lista.length - 1) { lista.splice(i + 1, 0, lista.splice(i, 1)[0]); desenha(); } } })])); }); }
        desenha();
        area.appendChild(el('p', { class: 'nota', text: m ? 'Modelo próprio deste cliente.' : 'Sem modelo próprio: usando o PADRÃO. Salvar cria o modelo deste cliente.' }));
        area.appendChild(el('label', {}, ['Título do relatório', tit])); area.appendChild(ul);
        area.appendChild(el('button', { type: 'button', class: 'btn', text: 'Salvar modelo', style: 'justify-self:start', onclick: async function () {
          var cols = lista.filter(function (x) { return x.on; }).map(function (x) { return { campo: x.campo, titulo: x.titulo.trim() || x.campo }; });
          if (!cols.length) { toast('Escolha ao menos uma coluna.', 'er'); return; }
          try { if (m) await consulta(sb.from('liberacao_modelos').update({ titulo: tit.value.trim() || 'RELAÇÃO DE FUNCIONÁRIOS PARA LIBERAÇÃO DE ACESSO', colunas: cols }).eq('cliente', sel.value));
            else await consulta(sb.from('liberacao_modelos').insert({ cliente: sel.value, titulo: tit.value.trim() || 'RELAÇÃO DE FUNCIONÁRIOS PARA LIBERAÇÃO DE ACESSO', colunas: cols }));
            toast('Modelo salvo. Vale para as próximas relações geradas.', 'ok'); mods = await consulta(sb.from('liberacao_modelos').select('*').order('cliente')); pintar();
          } catch (e) { toast(erroTexto(e), 'er'); }
        } }));
      }
      sel.onchange = pintar; pintar(); cfgBox.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
    };
    bCons.onclick = consultar; obra.onchange = function () { limpar(res); carregarHist(); };
    if (obra.value) await consultar(); else await carregarHist();
  }

  /* ================= SESMT: PAINEL (dashboard do módulo) ================= */
  async function pgPainelSESMT(c) {
    var base = await carregarBase(true), ativos = {};
    base.funcionarios.forEach(function (f) { if (f.situacao === 'ativo') ativos[f.id] = 1; });
    var kAso = el('div', { class: 'kpis' }), kInt = el('div', { class: 'kpis' }), pendBox = el('div', { style: 'display:grid;gap:10px' }), rap = el('div', { class: 'rapidos' });
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('div', {}, [el('span', { class: 'selo', style: 'background:var(--okbg);color:var(--sesmt2,#0B5E53);margin-bottom:8px', text: 'SEGURANÇA DO TRABALHO' }),
      el('h1', { class: 'tit', text: 'Painel SESMT' }), el('p', { class: 'nota', style: 'font-size:15px;margin-top:4px', text: 'ASO, integrações e liberações por obra dos funcionários ativos, com o mesmo cadastro do RH.' })])]));
    function kpi(box, t, n, cor, ir) { box.appendChild(el('button', { type: 'button', class: 'card kpi', onclick: ir }, [el('small', { text: t }), el('b', { text: String(n), style: cor || '' })])); }
    if (pode('sesmt.aso') || pode('aso.situacao')) {
      c.appendChild(el('h2', { text: 'ASO' })); c.appendChild(kAso);
      try {
        var as = (await rpc('aso_situacoes')).filter(function (x) { return ativos[x.funcionario_id]; }), ct = {};
        as.forEach(function (x) { ct[x.status] = (ct[x.status] || 0) + 1; });
        var irA = function (f) { return function () { if (!pode('sesmt.aso')) return; S.asoFiltro = f; irPara('aso'); }; };
        kpi(kAso, 'Válidos', ct.VALIDO || 0, 'color:var(--ok)', irA('VALIDO')); kpi(kAso, 'Vencem em breve', ct.VENCENDO || 0, 'color:var(--av)', irA('VENCENDO'));
        kpi(kAso, 'Vencidos', ct.VENCIDO || 0, 'color:var(--er)', irA('VENCIDO')); kpi(kAso, 'Pendentes de atualização', ct.PENDENTE || 0, 'color:var(--av)', irA('PENDENTE')); kpi(kAso, 'Sem ASO (ativos)', ct.SEM_ASO || 0, '', irA('SEM_ASO'));
      } catch (e) { kAso.appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); }
    }
    if (pode('sesmt.integracao') || pode('integracao.situacao')) {
      c.appendChild(el('h2', { text: 'Integrações e liberações por obra' })); c.appendChild(kInt);
      try {
        var r = await Promise.all([rpc('integracao_matriz', { p_funcionario: null }), rpc('liberacoes_obra', { p_funcionario: null })]), ci = {};
        r[0].forEach(function (m) { ci[m.status] = (ci[m.status] || 0) + 1; });
        var lib = r[1].filter(function (l) { return l.liberado; }).length;
        var irI = function (f) { return function () { if (!pode('sesmt.integracao')) return; S.intFiltro = f; irPara('integracoes'); }; };
        kpi(kInt, 'Funcionário × obra liberados', lib + ' de ' + r[1].length, 'color:var(--ok)', irI(''));
        kpi(kInt, 'Sem integração', ci.SEM_INTEGRACAO || 0, 'color:var(--er)', irI('SEM_INTEGRACAO')); kpi(kInt, 'Vencidas', ci.VENCIDA || 0, 'color:var(--er)', irI('VENCIDA'));
        kpi(kInt, 'Vencendo', ci.VENCENDO || 0, 'color:var(--av)', irI('VENCENDO')); kpi(kInt, 'Aguardando realização', ci.AGUARDANDO_REALIZACAO || 0, 'color:var(--bl)', irI('AGUARDANDO_REALIZACAO'));
        kpi(kInt, 'Aguardando documentação', ci.AGUARDANDO_DOCUMENTACAO || 0, 'color:var(--av)', irI('AGUARDANDO_DOCUMENTACAO'));
      } catch (e) { kInt.appendChild(el('p', { class: 'msg er', text: erroTexto(e) })); }
    }
    if (pode('sesmt.aso')) rap.appendChild(el('button', { type: 'button', class: 'rapido', onclick: function () { irPara('aso'); } }, [icone('aso', 22), el('span', { text: 'Lançar ou consultar ASO' })]));
    if (pode('sesmt.integracao')) rap.appendChild(el('button', { type: 'button', class: 'rapido', onclick: function () { irPara('integracoes'); } }, [icone('integracoes', 22), el('span', { text: 'Lançar ou consultar integrações' })]));
    if (pode('liberacoes.ver')) rap.appendChild(el('button', { type: 'button', class: 'rapido', onclick: function () { irPara('liberacoes'); } }, [icone('liberacoes', 22), el('span', { text: 'Liberações para a portaria' })]));
    c.appendChild(el('div', { class: 'duas' }, [el('section', { class: 'card', style: 'display:grid;gap:12px;align-content:start' }, [el('h2', { text: 'Pendências do SESMT' }), pendBox]),
      el('section', { class: 'card', style: 'display:grid;gap:12px;align-content:start' }, [el('h2', { text: 'Acesso rápido' }), rap.childNodes.length ? rap : el('p', { class: 'nota', text: 'Nenhuma funcionalidade do SESMT liberada para o seu usuário. Peça ao administrador.' })])]));
    S.pintarPendDash = function () {
      if (!document.body.contains(pendBox)) { S.pintarPendDash = null; return; }
      limpar(pendBox);
      var l = (S.pend || []).filter(function (p) { return p.amb === 'SESMT'; });
      if (!l.length) { pendBox.appendChild(el('p', { class: 'msg ok', text: 'Nenhuma pendência para o seu acesso.' })); return; }
      l.forEach(function (p) { pendBox.appendChild(el('button', { type: 'button', class: 'pend ' + p.tipo, onclick: function () { irPendencia(p); } }, [el('b', { text: String(p.n) }), el('span', { text: p.t })])); });
    };
    S.pintarPendDash();
  }

  /* ================= SESMT: ASO (dados médicos só para sesmt.aso — conferido no banco e no Storage) ================= */
  var ROT_ASO_TIPO = { ADMISSIONAL: 'Admissional', PERIODICO: 'Periódico', RETORNO_TRABALHO: 'Retorno ao trabalho', MUDANCA_RISCOS: 'Mudança de riscos ocupacionais', DEMISSIONAL: 'Demissional' };
  var ROT_ASO_ST = { VALIDO: ['Válido', 'ok'], VENCENDO: ['Vence em breve', 'av'], VENCIDO: ['Vencido', 'er'], PENDENTE: ['Pendente de atualização', 'av'], SEM_ASO: ['Sem ASO', 'ne'], SEM_VALIDADE: ['Sem validade (demissional)', 'ne'], CANCELADO: ['Cancelado', 'ne'] };
  function seloAso(x) { var st = x ? x.status : 'SEM_ASO', r = ROT_ASO_ST[st] || [st, 'ne']; return el('span', { class: 'selo ' + r[1], text: r[0] + (x && x.vencimento && st !== 'SEM_ASO' ? ' · ' + dataBR(x.vencimento) : '') }); }
  function somaMeses(iso, m) { if (!iso) return ''; var p = iso.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1 + m, p[2])); if (d.getUTCDate() !== p[2]) d = new Date(Date.UTC(p[0], p[1] + m, 0)); return d.toISOString().slice(0, 10); }
  async function pgASO(c) {
    if (!pode('sesmt.aso')) { limpar(c).appendChild(el('p', { class: 'msg er', text: 'Seu usuário não tem acesso ao ASO.' })); return; }
    var base = await carregarBase(true), cfgL = await consulta(sb.from('sesmt_config').select('chave,valor')), cfg = {};
    cfgL.forEach(function (x) { cfg[x.chave] = Number(x.valor); });
    var validade = cfg.aso_validade_meses || 12, alerta = cfg.aso_alerta_dias || 30;
    var emps = base.empresas || [], mapaE = {}, mapaO = {}, mapaF = {};
    emps.forEach(function (e) { mapaE[e.id] = e; }); base.obras.forEach(function (o) { mapaO[o.id] = o; }); base.funcionarios.forEach(function (f) { mapaF[f.id] = f; });
    var lista = [], sits = {};
    var busca = el('input', { type: 'search', placeholder: 'Pesquisar funcionário ou matrícula' });
    var fSt = selecao([['', 'Todas as situações']].concat(['VALIDO', 'VENCENDO', 'VENCIDO', 'PENDENTE', 'SEM_ASO'].map(function (k) { return [k, ROT_ASO_ST[k][0]]; })), S.asoFiltro || '');
    var fEmp = selecao([['', 'Todas as empresas'], ['-', 'Sem empresa definida']].concat(emps.map(function (e) { return [e.id, e.nome_fantasia || e.razao_social]; })), '');
    var fObra = selecao([['', 'Todas as obras']].concat(base.obras.map(function (o) { return [o.id, nomeObra(o)]; })), '');
    var fDe = el('input', { type: 'date' }), fAte = el('input', { type: 'date' });
    var modo = selecao([['func', 'Por funcionário (ASO vigente)'], ['hist', 'Histórico (todos os ASOs)']], 'func');
    var kpis = el('div', { class: 'kpis' }), painel = el('div'), tabela = el('div', { class: 'tw' });
    var bNovo = el('button', { type: 'button', class: 'btn', text: 'Lançar ASO' }), bCfg = el('button', { type: 'button', class: 'btn sec', text: 'Prazos' });
    bCfg.hidden = !pode('sesmt.config');
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('h1', { class: 'tit', text: 'ASO — Atestado de Saúde Ocupacional' }), el('div', { class: 'acoes' }, [bNovo, bCfg])]));
    c.appendChild(el('p', { class: 'nota', text: 'Dados ocupacionais restritos ao SESMT e administradores. Validade sugerida: ' + validade + ' meses (a data do documento prevalece). "Vence em breve" = até ' + alerta + ' dias.' }));
    c.appendChild(kpis); c.appendChild(painel);
    c.appendChild(el('div', { class: 'filtros' }, [el('label', { style: 'flex:1;min-width:200px' }, ['Pesquisar', busca]), el('label', {}, ['Visualização', modo]), el('label', {}, ['Situação', fSt]),
      el('label', {}, ['Empresa de vínculo', fEmp]), el('label', {}, ['Obra', fObra]), el('label', {}, ['Realizado de', fDe]), el('label', {}, ['até', fAte])]));
    c.appendChild(el('section', { class: 'card' }, [tabela]));

    async function carregar() {
      var r = await Promise.all([consulta(sb.from('asos_lista').select('*').order('realizado_em', { ascending: false })), rpc('aso_situacoes')]);
      lista = r[0]; sits = {}; r[1].forEach(function (x) { sits[x.funcionario_id] = x; }); pintar();
    }
    S.recarregarASO = function () { carregar().catch(function () { /* ignora */ }); };
    function passaFiltros(fid, a) {
      var f = mapaF[fid] || {}, t = chave(busca.value);
      if (t && chave((f.nome || (a && a.funcionario_nome) || '') + ' ' + (f.matricula || '')).indexOf(t) < 0) return false;
      if (fEmp.value === '-' && f.empresa_id) return false;
      if (fEmp.value && fEmp.value !== '-' && (a && modo.value === 'hist' ? a.empresa_vinculo_id : f.empresa_id) !== fEmp.value) return false;
      if (fObra.value && (!a || a.obra_id !== fObra.value)) return false;
      if (fDe.value && (!a || a.realizado_em < fDe.value)) return false;
      if (fAte.value && (!a || a.realizado_em > fAte.value)) return false;
      return true;
    }
    function pintar() {
      var cont = { VALIDO: 0, VENCENDO: 0, VENCIDO: 0, PENDENTE: 0, SEM_ASO: 0 }, vig = {};
      lista.forEach(function (a) { if (a.vigente) vig[a.funcionario_id] = a; });
      base.funcionarios.forEach(function (f) { if (f.situacao !== 'ativo') return; var st = (sits[f.id] || {}).status || 'SEM_ASO'; if (cont[st] != null) cont[st]++; });
      limpar(kpis);
      [['VALIDO', 'Válidos'], ['VENCENDO', 'Vencem em até ' + alerta + ' dias'], ['VENCIDO', 'Vencidos'], ['PENDENTE', 'Pendentes de atualização'], ['SEM_ASO', 'Sem ASO (ativos)']].forEach(function (k) {
        kpis.appendChild(el('button', { type: 'button', class: 'card kpi', style: 'text-align:left;cursor:pointer;border:0', onclick: function () { modo.value = 'func'; fSt.value = k[0]; S.asoFiltro = k[0]; pintar(); } },
          [el('small', { text: k[1] }), el('b', { text: String(cont[k[0]]), style: k[0] === 'VENCIDO' ? 'color:var(--er)' : k[0] === 'VENCENDO' || k[0] === 'PENDENTE' ? 'color:var(--av)' : '' })]));
      });
      var tb = el('tbody'), n = 0, cab;
      if (modo.value === 'func') {
        cab = ['Funcionário', 'Empresa de vínculo', 'Tipo', 'Realizado', 'Vencimento', 'Situação', ''];
        base.funcionarios.forEach(function (f) {
          if (f.situacao !== 'ativo') return;
          var a = vig[f.id], st = (sits[f.id] || {}).status || 'SEM_ASO';
          if (fSt.value && st !== fSt.value) return;
          if (!passaFiltros(f.id, a)) return; n++;
          tb.appendChild(el('tr', {}, [el('td', { text: f.nome + (f.matricula ? ' (' + f.matricula + ')' : '') }), el('td', { text: f.empresa_id && mapaE[f.empresa_id] ? (mapaE[f.empresa_id].nome_fantasia || mapaE[f.empresa_id].razao_social) : '—' }),
            el('td', { text: a ? ROT_ASO_TIPO[a.tipo] : '' }), el('td', { text: a ? dataBR(a.realizado_em) : '' }), el('td', { text: a && a.vencimento ? dataBR(a.vencimento) : '' }),
            el('td', {}, [seloAso(sits[f.id])]),
            el('td', {}, [el('div', { class: 'acoes' }, [a ? el('button', { type: 'button', class: 'btn sec min', text: 'Abrir', onclick: function () { detalhe(a.id); } }) : null,
              el('button', { type: 'button', class: 'btn sec min', text: 'Lançar', onclick: function () { formulario(null, f.id); } })])])]));
        });
      } else {
        cab = ['Funcionário', 'Tipo', 'Realizado', 'Vencimento', 'Obra', 'Situação', ''];
        lista.forEach(function (a) {
          if (fSt.value && a.status !== fSt.value) return;
          if (!passaFiltros(a.funcionario_id, a)) return; n++;
          tb.appendChild(el('tr', { style: a.situacao === 'CANCELADO' ? 'opacity:.55' : '' }, [el('td', { text: a.funcionario_nome + (a.vigente ? '' : ' (anterior)') }), el('td', { text: ROT_ASO_TIPO[a.tipo] }), el('td', { text: dataBR(a.realizado_em) }),
            el('td', { text: a.vencimento ? dataBR(a.vencimento) : '—' }), el('td', { text: a.obra_id ? nomeObra(mapaO[a.obra_id]) : '' }), el('td', {}, [seloAso(a)]),
            el('td', {}, [el('button', { type: 'button', class: 'btn sec min', text: 'Abrir', onclick: function () { detalhe(a.id); } })])]));
        });
      }
      limpar(tabela);
      tabela.appendChild(el('p', { class: 'nota', text: n + ' linha(s)', style: 'margin-bottom:8px' }));
      tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, cab.map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    function formulario(a, fid) {
      limpar(painel);
      var ativos = base.funcionarios.filter(function (f) { return f.situacao === 'ativo' || (a && f.id === a.funcionario_id); });
      var func = selecao([['', '— escolha o funcionário —']].concat(ativos.map(function (f) { return [f.id, f.nome + (f.matricula ? ' (' + f.matricula + ')' : '')]; })), a ? a.funcionario_id : (fid || ''));
      if (a) func.disabled = true;
      var info = el('p', { class: 'nota' });
      function mostraInfo() { var f = mapaF[func.value]; info.textContent = f ? 'CPF: ' + (f.cpf || '—') + ' · RG: ' + (f.rg ? f.rg + (f.rg_orgao ? ' ' + f.rg_orgao : '') + (f.rg_uf ? '/' + f.rg_uf : '') : '—') + ' · Empresa de vínculo: ' + (f.empresa_id && mapaE[f.empresa_id] ? mapaE[f.empresa_id].razao_social : 'não definida') : ''; }
      func.onchange = mostraInfo; mostraInfo();
      var tipo = selecao(Object.keys(ROT_ASO_TIPO).map(function (k) { return [k, ROT_ASO_TIPO[k]]; }), a ? a.tipo : 'PERIODICO');
      var apt = selecao([['APTO', 'Apto'], ['INAPTO', 'Inapto'], ['', 'Não informado']], a ? (a.aptidao || '') : 'APTO');
      var med = el('input', { value: a ? (a.medico_clinica || '') : '', placeholder: 'opcional' });
      var real = el('input', { type: 'date', value: a ? a.realizado_em : hojeISO(), max: hojeISO() });
      var venc = el('input', { type: 'date', value: a ? (a.vencimento || '') : somaMeses(hojeISO(), validade) });
      var vencEditado = !!a;
      venc.oninput = function () { vencEditado = true; };
      real.onchange = function () { if (!vencEditado && tipo.value !== 'DEMISSIONAL') venc.value = somaMeses(real.value, validade); };
      tipo.onchange = function () { if (!vencEditado) venc.value = tipo.value === 'DEMISSIONAL' ? '' : somaMeses(real.value, validade); };
      var empA = selecao([['', '—']].concat(emps.filter(function (e) { return e.ativa || (a && a.empresa_atuacao_id === e.id); }).map(function (e) { return [e.id, e.nome_fantasia || e.razao_social]; })), a ? (a.empresa_atuacao_id || '') : '');
      var obra = selecao([['', '—']].concat(base.obras.map(function (o) { return [o.id, nomeObra(o)]; })), a ? (a.obra_id || '') : '');
      var obs = el('input', { value: a ? (a.observacao || '') : '' }), mot = el('input', { placeholder: 'Obrigatório para alterar' });
      var msg = el('p', { class: 'msg er', hidden: true }), salvar = el('button', { type: 'button', class: 'btn', text: a ? 'Salvar alteração' : 'Lançar ASO' });
      var campos = [el('label', { style: 'grid-column:1/-1' }, ['Funcionário *', func]), info, el('label', {}, ['Tipo *', tipo]), el('label', {}, ['Aptidão', apt]), el('label', {}, ['Médico / clínica', med]),
        el('label', {}, ['Data de realização *', real]), el('label', {}, ['Data de vencimento (do documento)', venc]), el('label', {}, ['Empresa/unidade de atuação', empA]), el('label', {}, ['Obra', obra]), el('label', {}, ['Observação', obs])];
      if (a) campos.push(el('label', {}, ['Motivo da alteração *', mot]));
      painel.appendChild(el('section', { class: 'card' }, [el('h2', { text: a ? 'Alterar ASO' : 'Lançar ASO', style: 'margin-bottom:8px' }),
        el('p', { class: 'nota', text: 'O vencimento vem sugerido em ' + validade + ' meses; corrija para a data que consta no documento. Deixe vazio só para demissional ou documento sem validade.' }),
        el('div', { class: 'form' }, campos), el('div', { class: 'acoes', style: 'margin-top:12px' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { limpar(painel); } })]), msg]));
      salvar.onclick = async function () {
        msg.hidden = true;
        if (!func.value) { msg.hidden = false; msg.textContent = 'Escolha o funcionário.'; return; }
        if (!real.value) { msg.hidden = false; msg.textContent = 'Informe a data de realização.'; return; }
        if (venc.value && venc.value < real.value) { msg.hidden = false; msg.textContent = 'O vencimento não pode ser anterior à realização.'; return; }
        var p = { funcionario_id: func.value, tipo: tipo.value, aptidao: apt.value, medico_clinica: med.value, realizado_em: real.value, vencimento: venc.value, empresa_atuacao_id: empA.value, obra_id: obra.value, observacao: obs.value };
        salvar.disabled = true;
        try {
          if (a) { if (!mot.value.trim()) throw new Error('Informe o motivo da alteração.'); delete p.funcionario_id; await rpc('aso_atualizar', { p_aso: a.id, p: p, p_motivo: mot.value }); toast('ASO alterado.', 'ok'); await carregar(); detalhe(a.id); }
          else {
            if (!venc.value && tipo.value !== 'DEMISSIONAL' && !confirm('Sem data de vencimento: o sistema usará o prazo padrão de ' + validade + ' meses. Continuar?')) { salvar.disabled = false; return; }
            var id = await rpc('aso_registrar', { p: p }); toast('ASO lançado. Anexe o documento, se houver.', 'ok'); await carregar(); detalhe(id);
          }
        } catch (e) { msg.hidden = false; msg.textContent = erroTexto(e); } finally { salvar.disabled = false; }
      };
      painel.scrollIntoView({ behavior: 'smooth' });
    }
    async function detalhe(id) {
      limpar(painel);
      var a = lista.filter(function (x) { return x.id === id; })[0]; if (!a) return;
      var evs = await consulta(sb.from('asos_eventos').select('tipo,detalhe,em,por_nome').eq('aso_id', id).order('em', { ascending: false }));
      var box = el('section', { class: 'card', style: 'display:grid;gap:8px' });
      box.appendChild(el('h2', { text: 'ASO de ' + a.funcionario_nome }));
      box.appendChild(el('div', {}, [seloAso(a), a.vigente ? el('span', { class: 'nota', text: ' ASO vigente' }) : el('span', { class: 'nota', text: ' (ASO anterior)' })]));
      [['Matrícula', a.matricula], ['CPF', a.cpf], ['RG', a.rg ? a.rg + (a.rg_orgao ? ' ' + a.rg_orgao : '') + (a.rg_uf ? '/' + a.rg_uf : '') : null], ['Empresa de vínculo (no lançamento)', a.empresa_vinculo_nome],
        ['Empresa/unidade de atuação', a.empresa_atuacao_nome], ['Obra', a.obra_id ? nomeObra(mapaO[a.obra_id]) : null], ['Tipo', ROT_ASO_TIPO[a.tipo]], ['Aptidão', a.aptidao === 'APTO' ? 'Apto' : a.aptidao === 'INAPTO' ? 'Inapto' : null],
        ['Médico / clínica', a.medico_clinica], ['Realizado em', dataBR(a.realizado_em)], ['Vencimento', a.vencimento ? dataBR(a.vencimento) + (a.vencimento_origem === 'padrao' ? ' (prazo padrão)' : '') : 'sem validade'],
        ['Observação', a.observacao], ['Lançado por', a.registrado_por_nome], ['Cancelamento', a.cancelado_motivo]].forEach(function (k) { if (k[1]) box.appendChild(el('p', {}, [el('b', { text: k[0] + ': ' }), document.createTextNode(k[1])])); });
      var acoes = el('div', { class: 'acoes' });
      if (a.anexo_path) acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Abrir documento', onclick: function () { abrirAnexo(a.anexo_path, 'sesmt-arquivos'); } }));
      if (a.situacao !== 'CANCELADO') {
        var inp = el('input', { type: 'file', accept: 'image/*,application/pdf', hidden: true });
        var bAn = el('button', { type: 'button', class: 'btn sec min', text: a.anexo_path ? 'Substituir documento' : 'Anexar documento (PDF/foto)', onclick: function () { inp.click(); } });
        inp.onchange = async function () {
          var arq = inp.files[0]; if (!arq) return; bAn.disabled = true; bAn.textContent = 'Enviando…';
          try {
            var blob = /^image\//.test(arq.type) ? await reduzirImagem(arq, 1800, 0.82) : arq;
            if (blob.size > 5 * 1024 * 1024) throw new Error('Arquivo maior que 5 MB.');
            var caminho = 'aso/' + a.id + '/' + Date.now() + '.' + (blob.type === 'application/pdf' ? 'pdf' : 'jpg');
            var up = await sb.storage.from('sesmt-arquivos').upload(caminho, blob, { contentType: blob.type, upsert: false }); if (up.error) throw up.error;
            await rpc('aso_anexar', { p_aso: a.id, p_path: caminho }); toast('Documento anexado.', 'ok'); await carregar(); detalhe(a.id);
          } catch (e) { toast(erroTexto(e), 'er'); bAn.disabled = false; bAn.textContent = 'Anexar documento (PDF/foto)'; }
        };
        acoes.appendChild(bAn); acoes.appendChild(inp);
        acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Alterar', onclick: function () { formulario(a); } }));
        acoes.appendChild(el('button', { type: 'button', class: 'btn perigo min', text: 'Cancelar lançamento', onclick: async function () {
          var m = prompt('Motivo do cancelamento (o registro é preservado):'); if (!m) return;
          try { await rpc('aso_cancelar', { p_aso: a.id, p_motivo: m }); toast('Lançamento cancelado.', 'ok'); await carregar(); detalhe(a.id); } catch (e) { toast(erroTexto(e), 'er'); }
        } }));
      }
      acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Fechar', onclick: function () { limpar(painel); } }));
      box.appendChild(acoes);
      box.appendChild(el('h2', { text: 'Histórico de alterações', style: 'font-size:15px' }));
      evs.forEach(function (e) { box.appendChild(el('p', { class: 'nota', text: dataHoraBR(e.em) + ' · ' + e.tipo + ' · ' + (e.detalhe || '') + ' · ' + (e.por_nome || '') })); });
      painel.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
    }
    function prazos() {
      limpar(painel);
      var v = el('input', { type: 'number', min: '1', max: '60', value: String(validade) }), al = el('input', { type: 'number', min: '1', max: '180', value: String(alerta) });
      var ok = el('button', { type: 'button', class: 'btn', text: 'Salvar prazos' });
      painel.appendChild(el('section', { class: 'card' }, [el('h2', { text: 'Prazos do ASO', style: 'margin-bottom:8px' }),
        el('div', { class: 'form' }, [el('label', {}, ['Validade sugerida (meses)', v]), el('label', {}, ['"Vence em breve" com antecedência de (dias)', al])]),
        el('div', { class: 'acoes', style: 'margin-top:12px' }, [ok, el('button', { type: 'button', class: 'btn sec', text: 'Fechar', onclick: function () { limpar(painel); } })])]));
      ok.onclick = async function () {
        try {
          await consulta(sb.from('sesmt_config').update({ valor: Number(v.value) }).eq('chave', 'aso_validade_meses'));
          await consulta(sb.from('sesmt_config').update({ valor: Number(al.value) }).eq('chave', 'aso_alerta_dias'));
          toast('Prazos salvos. Lançamentos já feitos mantêm a data registrada.', 'ok'); irPara('aso');
        } catch (e) { toast(erroTexto(e), 'er'); }
      };
    }
    [busca].forEach(function (x) { x.oninput = pintar; }); [fSt, fEmp, fObra, fDe, fAte, modo].forEach(function (x) { x.onchange = function () { if (x === fSt) S.asoFiltro = fSt.value; pintar(); }; });
    bNovo.onclick = function () { formulario(null); }; bCfg.onclick = prazos;
    await carregar();
  }

  /* ================= SESMT: INTEGRAÇÕES E LIBERAÇÕES POR OBRA (integração vale só para a obra e o tipo em que foi feita) ================= */
  var ROT_INT = { INTEGRADO: ['Integrado', 'ok'], VENCENDO: ['Vence em breve', 'av'], VENCIDA: ['Vencida', 'er'], SEM_INTEGRACAO: ['Sem integração', 'er'],
    AGUARDANDO_REALIZACAO: ['Aguardando realização', 'bl'], AGUARDANDO_DOCUMENTACAO: ['Aguardando documentação', 'av'], CANCELADA: ['Cancelada', 'ne'] };
  function seloInt(st) { var r = ROT_INT[st] || [st || '—', 'ne']; return el('span', { class: 'selo ' + r[1], text: r[0] }); }
  async function pgIntegracoes(c) {
    if (!pode('sesmt.integracao')) { limpar(c).appendChild(el('p', { class: 'msg er', text: 'Seu usuário não tem acesso às integrações.' })); return; }
    var base = await carregarBase(true), emps = base.empresas || [], mapaE = {}, mapaO = {}, mapaF = {};
    emps.forEach(function (e) { mapaE[e.id] = e; }); base.obras.forEach(function (o) { mapaO[o.id] = o; }); base.funcionarios.forEach(function (f) { mapaF[f.id] = f; });
    var tipos = [], exig = [], matriz = [], libs = [], regs = [], cfgL = await consulta(sb.from('sesmt_config').select('chave,valor')), cfg = {};
    cfgL.forEach(function (x) { cfg[x.chave] = Number(x.valor); });
    var clientes = []; base.obras.forEach(function (o) { var k = o.cliente || o.nome; if (clientes.indexOf(k) < 0) clientes.push(k); }); clientes.sort();
    var busca = el('input', { type: 'search', placeholder: 'Funcionário ou matrícula', value: S.intBusca || '' }); S.intBusca = null;
    var modo = selecao([['obra', 'Por funcionário e obra'], ['hist', 'Registros (histórico)']], 'obra');
    var fSt = selecao([['', 'Todas as situações'], ['PENDENTE', 'Sem integração ou vencida'], ['AGUARDANDO', 'Aguardando (realização/documento)'], ['INTEGRADO', 'Integrados'], ['VENCENDO', 'Vencendo'], ['VENCIDA', 'Vencidas'], ['SEM_INTEGRACAO', 'Sem integração'], ['AGUARDANDO_REALIZACAO', 'Aguardando realização'], ['AGUARDANDO_DOCUMENTACAO', 'Aguardando documentação']], S.intFiltro || '');
    var fEmp = selecao([['', 'Todas as empresas'], ['-', 'Sem empresa definida']].concat(emps.map(function (e) { return [e.id, e.nome_fantasia || e.razao_social]; })), '');
    var fObra = selecao([['', 'Todas as obras']].concat(base.obras.map(function (o) { return [o.id, nomeObra(o)]; })), '');
    var fCli = selecao([['', 'Todos os clientes']].concat(clientes.map(function (k) { return [k, k]; })), '');
    var fDe = el('input', { type: 'date' }), fAte = el('input', { type: 'date' });
    var kpis = el('div', { class: 'kpis' }), painel = el('div'), tabela = el('div', { class: 'tw' });
    var bNovo = el('button', { type: 'button', class: 'btn', text: 'Lançar integração' }), bCfg = el('button', { type: 'button', class: 'btn sec', text: 'Tipos e exigências por obra' });
    limpar(c);
    c.appendChild(el('div', { class: 'cab' }, [el('div', {}, [el('h1', { class: 'tit', text: 'Integrações e liberações' }), el('p', { class: 'nota', style: 'font-size:15px;margin-top:4px', text: 'Cada integração vale só para a obra e o tipo em que foi feita. Liberado na obra = integrações exigidas em dia + ASO válido.' })]), el('div', { class: 'acoes' }, [bNovo, bCfg])]));
    c.appendChild(kpis); c.appendChild(painel);
    c.appendChild(el('div', { class: 'filtros' }, [el('label', { style: 'flex:1;min-width:180px' }, ['Pesquisar', busca]), el('label', {}, ['Visualização', modo]), el('label', {}, ['Situação', fSt]),
      el('label', {}, ['Empresa de vínculo', fEmp]), el('label', {}, ['Obra', fObra]), el('label', {}, ['Cliente', fCli]), el('label', {}, ['Realizada de', fDe]), el('label', {}, ['até', fAte])]));
    c.appendChild(el('section', { class: 'card' }, [tabela]));
    async function carregar() {
      var r = await Promise.all([consulta(sb.from('integracao_tipos').select('*').order('nome')), consulta(sb.from('obra_integracoes_exigidas').select('*')),
        rpc('integracao_matriz', { p_funcionario: null }), rpc('liberacoes_obra', { p_funcionario: null }), consulta(sb.from('integracoes_lista').select('*').order('criado_em', { ascending: false }))]);
      tipos = r[0]; exig = r[1]; matriz = r[2]; libs = r[3]; regs = r[4]; pintar();
    }
    S.recarregarInt = function () { carregar().catch(function () { /* ignora */ }); };
    function grupoSt(st) { return st === 'SEM_INTEGRACAO' || st === 'VENCIDA' ? 'PENDENTE' : (st === 'AGUARDANDO_REALIZACAO' || st === 'AGUARDANDO_DOCUMENTACAO') ? 'AGUARDANDO' : st; }
    function passa(fid, oid, st, data, empId) {
      var f = mapaF[fid] || {}, o = mapaO[oid] || {}, t = chave(busca.value);
      if (t && chave((f.nome || '') + ' ' + (f.matricula || '')).indexOf(t) < 0) return false;
      if (fSt.value && st !== fSt.value && grupoSt(st) !== fSt.value) return false;
      var e = empId !== undefined ? empId : f.empresa_id;
      if (fEmp.value === '-' && e) return false; if (fEmp.value && fEmp.value !== '-' && e !== fEmp.value) return false;
      if (fObra.value && oid !== fObra.value) return false;
      if (fCli.value && (o.cliente || o.nome) !== fCli.value) return false;
      if ((fDe.value || fAte.value) && !data) return false;
      if (fDe.value && data < fDe.value) return false; if (fAte.value && data > fAte.value) return false;
      return true;
    }
    function pintar() {
      var cont = { INTEGRADO: 0, SEM_INTEGRACAO: 0, VENCENDO: 0, VENCIDA: 0, AGUARDANDO_REALIZACAO: 0, AGUARDANDO_DOCUMENTACAO: 0 };
      matriz.forEach(function (m) { if (cont[m.status] != null) cont[m.status]++; });
      limpar(kpis);
      [['INTEGRADO', 'Integrados'], ['SEM_INTEGRACAO', 'Sem integração'], ['VENCENDO', 'Vencem em até ' + (cfg.integracao_alerta_dias || 30) + ' dias'], ['VENCIDA', 'Vencidas'], ['AGUARDANDO_REALIZACAO', 'Aguardando realização'], ['AGUARDANDO_DOCUMENTACAO', 'Aguardando documentação']].forEach(function (k) {
        var cor = { SEM_INTEGRACAO: 'color:var(--er)', VENCIDA: 'color:var(--er)', VENCENDO: 'color:var(--av)', AGUARDANDO_DOCUMENTACAO: 'color:var(--av)', AGUARDANDO_REALIZACAO: 'color:var(--bl)', INTEGRADO: 'color:var(--ok)' }[k[0]];
        kpis.appendChild(el('button', { type: 'button', class: 'card kpi', onclick: function () { modo.value = 'obra'; fSt.value = k[0]; S.intFiltro = k[0]; pintar(); } }, [el('small', { text: k[1] }), el('b', { text: String(cont[k[0]]), style: cor })]));
      });
      var tb = el('tbody'), n = 0, cab;
      if (modo.value === 'obra') {
        cab = ['Funcionário', 'Obra / cliente', 'Por que entra', 'Integrações exigidas', 'ASO', 'Liberação', ''];
        libs.slice().sort(function (a, b) { return ((mapaF[a.funcionario_id] || {}).nome || '').localeCompare((mapaF[b.funcionario_id] || {}).nome || ''); }).forEach(function (l) {
          var itens = matriz.filter(function (m) { return m.funcionario_id === l.funcionario_id && m.obra_id === l.obra_id; });
          if (fSt.value && !itens.some(function (m) { return m.status === fSt.value || grupoSt(m.status) === fSt.value; })) return;
          var data = itens.map(function (m) { return m.realizada_em; }).filter(Boolean).sort().pop();
          if (!passa(l.funcionario_id, l.obra_id, fSt.value ? fSt.value : l.integracao, data)) return; n++;
          var f = mapaF[l.funcionario_id] || {}, o = mapaO[l.obra_id] || {};
          var lista = el('div', { style: 'display:grid;gap:4px' });
          itens.forEach(function (m) { lista.appendChild(el('div', { class: 'acoes', style: 'align-items:center;gap:6px' }, [seloInt(m.status), el('span', { class: 'nota', text: m.tipo_nome + (m.validade ? ' · até ' + dataBR(m.validade) : m.realizada_em ? ' · sem validade' : '') })])); });
          var falta = itens.filter(function (m) { return m.status === 'SEM_INTEGRACAO'; })[0];
          tb.appendChild(el('tr', {}, [el('td', { text: f.nome + (f.matricula ? ' (' + f.matricula + ')' : '') }), el('td', {}, [el('b', { text: nomeObra(o), style: 'font-weight:600;display:block' }), el('small', { class: 'nota', text: 'Cliente: ' + (o.cliente || o.nome || '') })]),
            el('td', { class: 'nota', text: l.origem }), el('td', {}, [lista]), el('td', {}, [l.aso ? seloAso({ status: l.aso }) : el('span', { class: 'nota', text: '—' })]),
            el('td', {}, [el('span', { class: 'selo ' + (l.liberado ? 'ok' : 'er'), text: l.liberado ? 'Liberado' : 'Pendente' })]),
            el('td', {}, [el('div', { class: 'acoes' }, [falta ? el('button', { type: 'button', class: 'btn sec min', text: 'Lançar', onclick: function () { formulario(null, { funcionario_id: l.funcionario_id, obra_id: l.obra_id, tipo_id: falta.tipo_id }); } }) : null,
              itens.filter(function (m) { return m.integracao_id; }).length ? el('button', { type: 'button', class: 'btn sec min', text: 'Abrir', onclick: function () { detalhe(itens.filter(function (m) { return m.integracao_id; })[0].integracao_id); } }) : null])])]));
        });
      } else {
        cab = ['Funcionário', 'Obra', 'Tipo', 'Realizada', 'Validade', 'Responsável', 'Situação', ''];
        regs.forEach(function (r) {
          if (!passa(r.funcionario_id, r.obra_id, r.status, r.realizada_em, r.empresa_vinculo_id)) return; n++;
          tb.appendChild(el('tr', { style: r.situacao === 'CANCELADA' ? 'opacity:.55' : '' }, [el('td', { text: r.funcionario_nome + (r.vigente ? '' : ' (anterior)') }), el('td', { text: r.obra_nome }), el('td', { text: r.tipo_nome }),
            el('td', { text: r.realizada_em ? dataBR(r.realizada_em) : (r.prevista_em ? 'prevista ' + dataBR(r.prevista_em) : '—') }), el('td', { text: r.validade ? dataBR(r.validade) : (r.realizada_em ? 'sem validade' : '—') }),
            el('td', { text: r.responsavel || '' }), el('td', {}, [seloInt(r.status)]), el('td', {}, [el('button', { type: 'button', class: 'btn sec min', text: 'Abrir', onclick: function () { detalhe(r.id); } })])]));
        });
      }
      limpar(tabela);
      tabela.appendChild(el('p', { class: 'nota', text: n + ' linha(s) · funcionários ativos com obra prevista, efetivo nos últimos ' + (cfg.integracao_janela_dias || 30) + ' dias ou integração registrada', style: 'margin-bottom:8px' }));
      if (!n) tabela.appendChild(el('p', { class: 'msg ok', text: 'Nada encontrado com estes filtros.' }));
      else tabela.appendChild(el('table', {}, [el('thead', {}, [el('tr', {}, cab.map(function (h) { return el('th', { text: h }); }))]), tb]));
    }
    function sugerirValidade(obra, tipo, data) {
      var e = obra ? exig.filter(function (x) { return x.obra_id === obra && x.tipo_id === tipo; })[0] : null, t = tipos.filter(function (x) { return x.id === tipo; })[0];
      var m = e && e.validade_meses ? e.validade_meses : (t ? t.validade_meses : null);
      return { meses: m, data: m && data ? somaMeses(data, m) : '' };
    }
    function formulario(i, pre) {
      limpar(painel); pre = pre || {};
      var ativos = base.funcionarios.filter(function (f) { return f.situacao === 'ativo' || (i && f.id === i.funcionario_id); });
      var func = selecao([['', '— escolha o funcionário —']].concat(ativos.map(function (f) { return [f.id, f.nome + (f.matricula ? ' (' + f.matricula + ')' : '')]; })), i ? i.funcionario_id : (pre.funcionario_id || ''));
      var obrasAtivas = base.obras.filter(function (o) { return o.situacao === 'ativa' || (i && i.obra_id === o.id) || pre.obra_id === o.id; });
      var obra = selecao([['', '— obra da integração —']].concat(obrasAtivas.map(function (o) { return [o.id, nomeObra(o)]; })), i ? i.obra_id : (pre.obra_id || ''));
      var tipo = selecao(tipos.filter(function (t) { return t.ativo || (i && i.tipo_id === t.id); }).map(function (t) { return [t.id, t.nome]; }), i ? i.tipo_id : (pre.tipo_id || (tipos[0] && tipos[0].id)));
      if (i) { func.disabled = true; obra.disabled = true; tipo.disabled = true; }
      // Modalidade (só no lançamento novo): individual ou várias obras
      var modal = el('div', { class: 'modo', role: 'group', 'aria-label': 'Modalidade do lançamento' });
      var bInd = el('button', { type: 'button', 'aria-pressed': 'true', text: 'Individual (uma obra)' }), bMul = el('button', { type: 'button', 'aria-pressed': 'false', text: 'Várias obras' });
      modal.appendChild(bInd); modal.appendChild(bMul);
      var multi = false, marcadas = {}, listaObras = el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px;max-height:340px;overflow:auto;padding:4px' });
      var buscaObra = el('input', { type: 'search', placeholder: 'Filtrar obras' }), contSel = el('span', { class: 'nota' });
      var blocoMulti = el('div', { style: 'display:grid;gap:8px', hidden: true }, [el('div', { class: 'acoes', style: 'align-items:center' }, [el('label', { style: 'flex:1;min-width:200px' }, ['Obras em que o funcionário fez a integração', buscaObra]), contSel,
        el('button', { type: 'button', class: 'btn sec min', text: 'Limpar seleção', onclick: function () { marcadas = {}; pintarObras(); } })]), listaObras]);
      var lObra = el('label', {}, ['Obra *', obra]);
      var info = el('p', { class: 'nota' });
      var sit = selecao([['REALIZADA', 'Realizada'], ['AGUARDANDO_REALIZACAO', 'Aguardando realização (agendar)']], i ? (i.situacao === 'AGUARDANDO_REALIZACAO' ? 'AGUARDANDO_REALIZACAO' : 'REALIZADA') : 'REALIZADA');
      var real = el('input', { type: 'date', value: i ? (i.realizada_em || '') : hojeISO(), max: hojeISO() }), prev = el('input', { type: 'date', value: i ? (i.prevista_em || '') : '' });
      var val = el('input', { type: 'date', value: i ? (i.validade || '') : '' }), valEd = !!i;
      var resp = el('input', { value: i ? (i.responsavel || '') : '', placeholder: 'Quem ministrou' }), obs = el('input', { value: i ? (i.observacao || '') : '' }), mot = el('input', { placeholder: 'Obrigatório para alterar' });
      var arq = el('input', { type: 'file', accept: 'image/*,application/pdf', style: 'min-height:0;padding:8px' });
      var lReal = el('label', {}, ['Data da integração *', real]), lPrev = el('label', {}, ['Data prevista', prev]), lVal = el('label', {}, ['Validade / próxima reciclagem', val]), lArq = el('label', {}, ['Comprovante (certificado ou lista de presença)', arq]);
      // registros já existentes do funcionário para o tipo, por obra
      function existentes(fid, tid) { var m = {}; regs.forEach(function (r) { if (r.funcionario_id === fid && r.tipo_id === tid && r.situacao !== 'CANCELADA') (m[r.obra_id] = m[r.obra_id] || []).push(r); }); return m; }
      function conflito(lista, data, ag) { // exata (bloqueia) ou válida no período (avisa)
        if (!lista) return null;
        var ex = lista.filter(function (r) { return ag ? r.situacao === 'AGUARDANDO_REALIZACAO' : r.realizada_em === data; })[0];
        if (ex) return { tipo: 'exata', r: ex };
        var vig = lista.filter(function (r) { return r.vigente && !ag && r.realizada_em && r.realizada_em <= data && (!r.validade || r.validade >= data); })[0];
        return vig ? { tipo: 'periodo', r: vig } : null;
      }
      function pintarObras() {
        limpar(listaObras);
        var ex = existentes(func.value, tipo.value), t = chave(buscaObra.value), ag = sit.value === 'AGUARDANDO_REALIZACAO';
        obrasAtivas.forEach(function (o) {
          if (t && chave(nomeObra(o) + ' ' + (o.cliente || '')).indexOf(t) < 0 && !marcadas[o.id]) return;
          var cf = func.value ? conflito(ex[o.id], real.value, ag) : null;
          var ck = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0;flex:none' }); ck.checked = !!marcadas[o.id];
          if (cf && cf.tipo === 'exata') { ck.disabled = true; ck.checked = false; delete marcadas[o.id]; }
          ck.onchange = function () { if (ck.checked) marcadas[o.id] = 1; else delete marcadas[o.id]; contar(); };
          var aviso = cf ? el('span', { class: 'selo ' + (cf.tipo === 'exata' ? 'er' : 'av'), text: cf.tipo === 'exata' ? 'Já lançada nesta data' : 'Válida até ' + (cf.r.validade ? dataBR(cf.r.validade) : 'sem validade') }) : null;
          var ver = cf ? el('button', { type: 'button', class: 'btn sec min', text: 'Revisar', onclick: function () { detalhe(cf.r.id); } }) : null;
          listaObras.appendChild(el('div', { style: 'display:flex;align-items:center;gap:10px;border:1px solid var(--bd);border-radius:10px;padding:8px 10px;background:var(--card)' },
            [el('label', { style: 'flex-direction:row;align-items:center;gap:10px;flex:1;cursor:pointer;font-weight:500' }, [ck, el('span', {}, [el('span', { text: nomeObra(o), style: 'display:block;color:var(--tx)' }), o.cliente ? el('small', { class: 'nota', text: 'Cliente: ' + o.cliente }) : null])]), aviso, ver]));
        });
        contar();
      }
      function contar() { var n = Object.keys(marcadas).length; contSel.textContent = n + ' obra(s) selecionada(s)'; }
      function setModo(m) { multi = m; bInd.setAttribute('aria-pressed', m ? 'false' : 'true'); bMul.setAttribute('aria-pressed', m ? 'true' : 'false'); blocoMulti.hidden = !m; lObra.hidden = m; atualiza(); if (m) pintarObras(); }
      bInd.onclick = function () { setModo(false); }; bMul.onclick = function () { if (obra.value) marcadas[obra.value] = 1; setModo(true); };
      function atualiza() {
        var f = mapaF[func.value], o = mapaO[obra.value], sg = sugerirValidade(multi ? null : obra.value, tipo.value, real.value);
        info.textContent = (f ? 'Empresa de vínculo: ' + (f.empresa_id && mapaE[f.empresa_id] ? mapaE[f.empresa_id].razao_social : 'não definida') : '') + (!multi && o ? ' · Cliente: ' + (o.cliente || o.nome) : '') +
          ' · Validade configurada' + (multi ? ' (por obra; pode variar)' : '') + ': ' + (sg.meses ? sg.meses + ' meses' : 'sem validade');
        if (!valEd) val.value = sit.value === 'REALIZADA' && !multi ? sg.data : '';
        var ag = sit.value === 'AGUARDANDO_REALIZACAO'; lReal.hidden = ag; lVal.hidden = ag; lPrev.hidden = !ag; lArq.hidden = ag || !!i;
        if (multi) pintarObras();
      }
      [func, obra, tipo, sit, real].forEach(function (x) { x.addEventListener('change', atualiza); }); val.oninput = function () { valEd = true; }; buscaObra.oninput = pintarObras;
      var msg = el('p', { class: 'msg er', hidden: true }), salvar = el('button', { type: 'button', class: 'btn', text: i ? 'Salvar alteração' : 'Lançar integração' }), confBox = el('div');
      var campos = [el('label', { style: 'grid-column:1/-1' }, ['Funcionário *', func]), lObra, el('label', {}, ['Tipo de integração *', tipo]), el('label', {}, ['Situação', sit]),
        lReal, lPrev, lVal, el('label', {}, ['Responsável pela realização', resp]), el('label', {}, ['Observação', obs]), lArq];
      if (i) campos.push(el('label', {}, ['Motivo da alteração *', mot]));
      var filhos = [el('h2', { text: i ? 'Alterar integração' : 'Lançar integração' })];
      if (!i) filhos.push(el('div', { style: 'display:grid;gap:6px' }, [el('span', { style: 'font-size:13px;font-weight:600;color:var(--tx2)', text: 'Modalidade do lançamento' }), modal]));
      filhos = filhos.concat([info, el('div', { class: 'form' }, campos), blocoMulti,
        el('p', { class: 'nota', text: multi ? 'Os dados acima são registrados uma vez e geram um registro independente para cada obra marcada.' : 'A validade vem da configuração do tipo/obra; corrija se o certificado indicar outra data. Deixe vazia para "sem validade" quando o tipo não tiver prazo.' }),
        confBox, el('div', { class: 'acoes' }, [salvar, el('button', { type: 'button', class: 'btn sec', text: 'Cancelar', onclick: function () { limpar(painel); } })]), msg]);
      painel.appendChild(el('section', { class: 'card', style: 'display:grid;gap:12px' }, filhos));
      atualiza(); if (pre.multi) setModo(true);
      async function anexarEm(ids) {
        var a = arq.files && arq.files[0]; if (!a || !ids.length) return 0;
        var blob = /^image\//.test(a.type) ? await reduzirImagem(a, 1800, 0.82) : a;
        if (blob.size > 5 * 1024 * 1024) throw new Error('Comprovante maior que 5 MB: os registros foram salvos; anexe um arquivo menor em cada um.');
        for (var k = 0; k < ids.length; k++) {
          var caminho = 'integracao/' + ids[k] + '/' + Date.now() + '.' + (blob.type === 'application/pdf' ? 'pdf' : 'jpg');
          var up = await sb.storage.from('sesmt-arquivos').upload(caminho, blob, { contentType: blob.type, upsert: false }); if (up.error) throw up.error;
          await rpc('integracao_anexar', { p_id: ids[k], p_path: caminho });
        }
        return ids.length;
      }
      salvar.onclick = async function () {
        msg.hidden = true;
        var ag = sit.value === 'AGUARDANDO_REALIZACAO';
        var obrasSel = multi ? Object.keys(marcadas) : (obra.value ? [obra.value] : []);
        if (!func.value || !tipo.value || !obrasSel.length) { msg.hidden = false; msg.textContent = multi ? 'Escolha o funcionário, o tipo e marque ao menos uma obra.' : 'Escolha funcionário, obra e tipo.'; return; }
        if (!ag && !real.value) { msg.hidden = false; msg.textContent = 'Informe a data da integração.'; return; }
        if (val.value && real.value && !ag && val.value < real.value) { msg.hidden = false; msg.textContent = 'A validade não pode ser anterior à integração.'; return; }
        var p = { funcionario_id: func.value, tipo_id: tipo.value, situacao: sit.value, realizada_em: ag ? '' : real.value, prevista_em: ag ? prev.value : '', validade: ag ? '' : val.value, responsavel: resp.value, observacao: obs.value };
        if (i) {
          salvar.disabled = true;
          try { if (!mot.value.trim()) throw new Error('Informe o motivo da alteração.'); await rpc('integracao_atualizar', { p_id: i.id, p: p, p_motivo: mot.value }); toast('Integração alterada.', 'ok'); await carregar(); detalhe(i.id); }
          catch (e) { msg.hidden = false; msg.textContent = erroTexto(e); } finally { salvar.disabled = false; }
          return;
        }
        // Conferência antes de salvar: relação das obras, duplicidades e integrações ainda válidas
        var ex = existentes(func.value, tipo.value), exatas = [], periodo = [];
        obrasSel.forEach(function (oid) { var cf = conflito(ex[oid], real.value, ag); if (cf && cf.tipo === 'exata') exatas.push(cf); else if (cf) periodo.push(cf); });
        if (exatas.length) { msg.hidden = false; msg.textContent = 'Já existe integração lançada nesta data em: ' + exatas.map(function (c) { return c.r.obra_nome; }).join(', ') + '. Revise o registro existente (nada foi alterado).'; return; }
        limpar(confBox);
        var f = mapaF[func.value], tp = tipos.filter(function (t) { return t.id === tipo.value; })[0];
        var ul = el('ul', { style: 'margin:0;padding-left:20px;display:grid;gap:4px' });
        obrasSel.forEach(function (oid) { var cf = periodo.filter(function (c) { return c.r.obra_id === oid; })[0], sg = sugerirValidade(oid, tipo.value, real.value);
          ul.appendChild(el('li', {}, [el('b', { text: nomeObra(mapaO[oid]), style: 'font-weight:600' }), el('span', { class: 'nota', text: ag ? ' · aguardando realização' : ' · validade ' + (val.value ? dataBR(val.value) : (sg.data ? dataBR(sg.data) + ' (configurada)' : 'sem validade')) + (cf ? ' · ATENÇÃO: já há integração válida até ' + (cf.r.validade ? dataBR(cf.r.validade) : 'sem validade') + ' (será registrada como reciclagem; a anterior fica no histórico)' : '') })])); });
        var ok = el('button', { type: 'button', class: 'btn', text: 'Confirmar ' + obrasSel.length + ' registro(s)' });
        confBox.appendChild(el('div', { class: 'msg ' + (periodo.length ? 'av' : 'ok'), style: 'display:grid;gap:8px' }, [
          el('b', { text: 'Confirme: ' + (f ? f.nome : '') + ' · ' + (tp ? tp.nome : '') + (ag ? ' · aguardando realização' : ' · ' + dataBR(real.value)) + ' — ' + obrasSel.length + ' obra(s):' }), ul,
          el('div', { class: 'acoes' }, [ok, el('button', { type: 'button', class: 'btn sec min', text: 'Revisar seleção', onclick: function () { limpar(confBox); } })])]));
        confBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        ok.onclick = async function () {
          ok.disabled = true; salvar.disabled = true;
          try {
            var ids = obrasSel.length === 1 && !multi ? [await rpc('integracao_registrar', { p: Object.assign({ obra_id: obrasSel[0] }, p) })] : await rpc('integracao_registrar_lote', { p: p, p_obras: obrasSel });
            var nAn = 0, avisoAn = '';
            try { nAn = await anexarEm(ids); } catch (e2) { avisoAn = ' ' + erroTexto(e2); }
            toast(ids.length + ' registro(s) de integração salvo(s)' + (nAn ? ', com comprovante' : '') + '.' + avisoAn, avisoAn ? 'av' : 'ok');
            await carregar(); atualizarPendencias();
            if (ids.length === 1) detalhe(ids[0]); else { limpar(painel); modo.value = 'hist'; busca.value = f ? f.nome : ''; pintar(); }
          } catch (e) { msg.hidden = false; msg.textContent = erroTexto(e); ok.disabled = false; } finally { salvar.disabled = false; }
        };
      };
      painel.scrollIntoView({ behavior: 'smooth' });
    }
    async function detalhe(id) {
      limpar(painel);
      var r = regs.filter(function (x) { return x.id === id; })[0]; if (!r) return;
      var evs = await consulta(sb.from('integracoes_eventos').select('tipo,detalhe,em,por_nome').eq('integracao_id', id).order('em', { ascending: false }));
      var o = mapaO[r.obra_id] || {};
      var box = el('section', { class: 'card', style: 'display:grid;gap:8px' }, [el('h2', { text: r.tipo_nome + ' — ' + r.funcionario_nome }), el('div', { class: 'acoes' }, [seloInt(r.status), el('span', { class: 'nota', text: r.vigente ? 'registro vigente desta obra/tipo' : 'registro anterior (histórico)' })])]);
      [['Obra', nomeObra(o)], ['Cliente', o.cliente || o.nome], ['Empresa de vínculo (no lançamento)', r.empresa_vinculo_nome], ['Realizada em', r.realizada_em ? dataBR(r.realizada_em) : null], ['Prevista para', r.prevista_em ? dataBR(r.prevista_em) : null],
        ['Validade', r.realizada_em ? (r.validade ? dataBR(r.validade) + (r.validade_origem === 'padrao' ? ' (prazo configurado)' : '') : 'sem validade') : null], ['Responsável', r.responsavel], ['Observação', r.observacao], ['Lançado por', r.registrado_por_nome], ['Cancelamento', r.cancelado_motivo]]
        .forEach(function (k) { if (k[1]) box.appendChild(el('p', {}, [el('b', { text: k[0] + ': ' }), document.createTextNode(k[1])])); });
      var acoes = el('div', { class: 'acoes' });
      if (r.anexo_path) acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Abrir comprovante', onclick: function () { abrirAnexo(r.anexo_path, 'sesmt-arquivos'); } }));
      if (r.situacao !== 'CANCELADA') {
        var inp = el('input', { type: 'file', accept: 'image/*,application/pdf', hidden: true });
        var bAn = el('button', { type: 'button', class: 'btn sec min', text: r.anexo_path ? 'Substituir comprovante' : 'Anexar certificado / lista de presença', onclick: function () { inp.click(); } });
        inp.onchange = async function () {
          var arq = inp.files[0]; if (!arq) return; bAn.disabled = true; bAn.textContent = 'Enviando…';
          try {
            var blob = /^image\//.test(arq.type) ? await reduzirImagem(arq, 1800, 0.82) : arq;
            if (blob.size > 5 * 1024 * 1024) throw new Error('Arquivo maior que 5 MB.');
            var caminho = 'integracao/' + r.id + '/' + Date.now() + '.' + (blob.type === 'application/pdf' ? 'pdf' : 'jpg');
            var up = await sb.storage.from('sesmt-arquivos').upload(caminho, blob, { contentType: blob.type, upsert: false }); if (up.error) throw up.error;
            await rpc('integracao_anexar', { p_id: r.id, p_path: caminho }); toast('Comprovante anexado.', 'ok'); await carregar(); detalhe(r.id); atualizarPendencias();
          } catch (e) { toast(erroTexto(e), 'er'); bAn.disabled = false; bAn.textContent = 'Anexar certificado / lista de presença'; }
        };
        acoes.appendChild(bAn); acoes.appendChild(inp);
        acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: r.situacao === 'AGUARDANDO_REALIZACAO' ? 'Registrar realização' : 'Alterar', onclick: function () { formulario(r); } }));
        acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Lançar em outras obras', onclick: function () { formulario(null, { funcionario_id: r.funcionario_id, tipo_id: r.tipo_id, multi: true }); } }));
        acoes.appendChild(el('button', { type: 'button', class: 'btn perigo min', text: 'Cancelar registro', onclick: async function () {
          var m = prompt('Motivo do cancelamento (o registro é preservado no histórico):'); if (!m) return;
          try { await rpc('integracao_cancelar', { p_id: r.id, p_motivo: m }); toast('Registro cancelado.', 'ok'); await carregar(); detalhe(r.id); atualizarPendencias(); } catch (e) { toast(erroTexto(e), 'er'); }
        } }));
      }
      acoes.appendChild(el('button', { type: 'button', class: 'btn sec min', text: 'Fechar', onclick: function () { limpar(painel); } }));
      box.appendChild(acoes);
      box.appendChild(el('h2', { text: 'Histórico', style: 'font-size:15px' }));
      evs.forEach(function (e) { box.appendChild(el('p', { class: 'nota', text: dataHoraBR(e.em) + ' · ' + e.tipo + ' · ' + (e.detalhe || '') + ' · ' + (e.por_nome || '') })); });
      painel.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
    }
    function configuracao() {
      limpar(painel);
      var box = el('section', { class: 'card', style: 'display:grid;gap:14px' }, [el('h2', { text: 'Tipos de integração' }), el('p', { class: 'nota', text: 'Validade em meses (vazio = sem validade). "Exigida em todas as obras" vale para qualquer obra, salvo dispensa na obra.' })]);
      var tbT = el('tbody');
      tipos.forEach(function (t) {
        var v = el('input', { type: 'number', min: '1', max: '120', value: t.validade_meses || '', style: 'max-width:110px' }), td = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' }), at = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' });
        td.checked = t.exigida_em_todas_obras; at.checked = t.ativo;
        tbT.appendChild(el('tr', {}, [el('td', { text: t.nome }), el('td', {}, [v]), el('td', {}, [td]), el('td', {}, [at]), el('td', {}, [el('button', { type: 'button', class: 'btn sec min', text: 'Salvar', onclick: async function () {
          try { await consulta(sb.from('integracao_tipos').update({ validade_meses: v.value ? Number(v.value) : null, exigida_em_todas_obras: td.checked, ativo: at.checked }).eq('id', t.id)); toast('Tipo atualizado. Lançamentos anteriores mantêm a validade registrada.', 'ok'); await carregar(); } catch (e) { toast(erroTexto(e), 'er'); }
        } })])]));
      });
      var nNome = el('input', { placeholder: 'Ex.: Integração do cliente / NR-35 da obra' }), nVal = el('input', { type: 'number', min: '1', max: '120', placeholder: 'meses' }), nTodas = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' });
      tbT.appendChild(el('tr', {}, [el('td', {}, [nNome]), el('td', {}, [nVal]), el('td', {}, [nTodas]), el('td', { text: '' }), el('td', {}, [el('button', { type: 'button', class: 'btn min', text: 'Adicionar', onclick: async function () {
        if (!nNome.value.trim()) { toast('Informe o nome do tipo.', 'er'); return; }
        try { await consulta(sb.from('integracao_tipos').insert({ nome: nNome.value.trim(), validade_meses: nVal.value ? Number(nVal.value) : null, exigida_em_todas_obras: nTodas.checked })); toast('Tipo cadastrado.', 'ok'); await carregar(); configuracao(); } catch (e) { toast(erroTexto(e), 'er'); }
      } })])]));
      box.appendChild(el('div', { class: 'tw' }, [el('table', {}, [el('thead', {}, [el('tr', {}, ['Tipo', 'Validade (meses)', 'Todas as obras', 'Ativo', ''].map(function (h) { return el('th', { text: h }); }))]), tbT])]));
      var obS = selecao([['', '— escolha a obra —']].concat(base.obras.filter(function (o) { return o.situacao === 'ativa'; }).map(function (o) { return [o.id, nomeObra(o)]; })), ''), exBox = el('div');
      box.appendChild(el('h2', { text: 'Exigências por obra' })); box.appendChild(el('label', { style: 'max-width:420px' }, ['Obra', obS])); box.appendChild(exBox);
      obS.onchange = function () {
        limpar(exBox); if (!obS.value) return;
        var tb = el('tbody');
        tipos.filter(function (t) { return t.ativo; }).forEach(function (t) {
          var e = exig.filter(function (x) { return x.obra_id === obS.value && x.tipo_id === t.id; })[0];
          var exige = t.exigida_em_todas_obras ? !(e && e.dispensada) : !!(e && !e.dispensada);
          var ck = el('input', { type: 'checkbox', style: 'width:22px;height:22px;min-height:0' }); ck.checked = exige;
          var v = el('input', { type: 'number', min: '1', max: '120', value: e && e.validade_meses ? e.validade_meses : '', placeholder: t.validade_meses ? String(t.validade_meses) + ' (do tipo)' : 'sem validade', style: 'max-width:150px' });
          tb.appendChild(el('tr', {}, [el('td', { text: t.nome }), el('td', {}, [ck]), el('td', {}, [v]), el('td', {}, [el('button', { type: 'button', class: 'btn sec min', text: 'Salvar', onclick: async function () {
            var linha = { obra_id: obS.value, tipo_id: t.id, validade_meses: v.value ? Number(v.value) : null, dispensada: t.exigida_em_todas_obras ? !ck.checked : !ck.checked };
            try {
              if (e) await consulta(sb.from('obra_integracoes_exigidas').update({ validade_meses: linha.validade_meses, dispensada: linha.dispensada }).eq('obra_id', obS.value).eq('tipo_id', t.id));
              else await consulta(sb.from('obra_integracoes_exigidas').insert(linha));
              toast('Exigência da obra salva.', 'ok'); await carregar(); obS.onchange(); atualizarPendencias();
            } catch (x) { toast(erroTexto(x), 'er'); }
          } })])]));
        });
        exBox.appendChild(el('div', { class: 'tw' }, [el('table', {}, [el('thead', {}, [el('tr', {}, ['Tipo', 'Exigida nesta obra', 'Validade nesta obra (meses)', ''].map(function (h) { return el('th', { text: h }); }))]), tb])]));
      };
      box.appendChild(el('button', { type: 'button', class: 'btn sec', text: 'Fechar', style: 'justify-self:start', onclick: function () { limpar(painel); } }));
      painel.appendChild(box); box.scrollIntoView({ behavior: 'smooth' });
    }
    busca.oninput = pintar; [modo, fSt, fEmp, fObra, fCli, fDe, fAte].forEach(function (x) { x.onchange = function () { if (x === fSt) S.intFiltro = fSt.value; pintar(); }; });
    bNovo.onclick = function () { formulario(null); }; bCfg.onclick = configuracao;
    await carregar();
  }

  function pgSESMT() {
    var c = limpar($('conteudo'));
    c.appendChild(el('h1', { class: 'tit', text: 'SESMT' }));
    c.appendChild(el('p', { class: 'msg av', text: 'Seu usuário ainda não tem módulos liberados no SESMT. Peça ao administrador (Usuários e acessos).' }));
  }

  /* ---------------- início ---------------- */
  if ('serviceWorker' in navigator) { window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { /* sem PWA */ }); }); }
  sb.auth.onAuthStateChange(function (ev) { if (ev === 'SIGNED_OUT' && S.usuario) { S.usuario = null; telaAcesso('login', 'Sessão encerrada. Entre novamente.'); } });
  (async function iniciar() {
    try {
      var sess = (await sb.auth.getSession()).data.session;
      if (!sess) { telaAcesso('login'); return; }
      await aposLogin(false);
    } catch (e) { telaAcesso('login', erroTexto(e)); }
  })();
})();
