const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const ROTA = path.join(__dirname, '..', 'routes', 'sendsms.js');

// Simula apenas as fronteiras externas (Express, ThingsBoard, SMS, chamadas).
// Nenhum teste contacta serviços reais nem lê o .env.
let sms, notificacoes, chamadas, falhaTb, handler;
const originalLoad = Module._load;

function carregarRota() {
    const stubs = {
        express: { Router: () => ({ get: (_, fn) => { handler = fn; } }) },
        '../config': {
            SENSORES_CRITICOS: ['porta'],
            SENSORES_COM_ESPERA: ['porta', 'pressao'],
            ESPERA_ALARME_MS: 60000,
        },
        '../helpers/logger': { logCall() {} },
        '../helpers/thingsboard': {
            getUsersForDevice: async () => {
                if (falhaTb) throw new Error('TB em baixo');
                return ['u1'];
            },
            fetchUsersWithPhone: async (ids) => ids.map(id => ({ id, name: id, phone: '910000000' })),
            getCallQueueUserIds: async () => ['u2'],
            sendTbNotification: async (_, assunto) => { notificacoes.push(assunto); },
        },
        '../helpers/sms': {
            dispatchSms: async (_, mensagem) => { sms.push(mensagem); return []; },
            addPiqueteTargets: async (targets, userIds) => ({ targets, userIds, piquete: false }),
            dispatchCall: async (_, mensagem) => { chamadas.push(mensagem); },
            resolveStatusTargets: async (targets) => targets,
        },
    };
    Module._load = function (id, parent, ...resto) {
        if (parent?.filename === ROTA && id in stubs) return stubs[id];
        return originalLoad.call(this, id, parent, ...resto);
    };
    // Estado das esperas é do módulo: recarregar para isolar cada teste.
    delete require.cache[require.resolve('../helpers/alarmHold')];
    delete require.cache[ROTA];
    require(ROTA);
}

async function pedir(query, deviceId = 'd1') {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({
        params: { deviceId },
        query: { unidadeName: 'U1', variavelName: 'Porta', variavel: 'porta', alarmTipo: 'boolean', valorAlarm: 'aberta', ...query },
    }, res);
    return res;
}

async function avancar(ms) {
    mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
}

beforeEach(() => {
    sms = []; notificacoes = []; chamadas = []; falhaTb = false;
    mock.timers.enable({ apis: ['setTimeout'] });
    carregarRota();
});
afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
    Module._load = originalLoad;
});

test('sensor sem espera avisa de imediato', async () => {
    await pedir({ type: 'created', variavel: 'outra' });
    assert.equal(sms.length, 1);
    assert.deepEqual(notificacoes, ['Alarme Acionado']);
});

test('sensor com espera só avisa (SMS, app e chamada) ao fim de 1 minuto', async () => {
    const res = await pedir({ type: 'created' });
    await avancar(59999);
    assert.equal(res.code, 200);
    assert.deepEqual([sms, notificacoes, chamadas], [[], [], []]);
    await avancar(1);
    assert.equal(sms.length, 1);
    assert.match(sms[0], /Alarme Acionado - Porta/);
    assert.deepEqual(notificacoes, ['Alarme Acionado']);
    assert.equal(chamadas.length, 1);
});

test('corrigido durante a espera não envia nada, mesmo sem o parâmetro variavel', async () => {
    await pedir({ type: 'created' });
    await avancar(30000);
    await pedir({ type: 'cleared', variavel: undefined });
    await avancar(60000);
    assert.deepEqual([sms, notificacoes, chamadas], [[], [], []]);
});

test('corrigido depois do aviso envia Alarme Corrigido', async () => {
    await pedir({ type: 'created' });
    await avancar(60000);
    await pedir({ type: 'cleared' });
    assert.deepEqual(notificacoes, ['Alarme Acionado', 'Alarme Corrigido']);
});

test('acionamento repetido não reinicia a contagem nem duplica o aviso', async () => {
    await pedir({ type: 'created' });
    await avancar(40000);
    await pedir({ type: 'created' });
    await avancar(20000);
    assert.equal(sms.length, 1);
    await avancar(60000);
    assert.equal(sms.length, 1);
});

test('atualização durante a espera não envia nada', async () => {
    await pedir({ type: 'created' });
    await pedir({ type: 'updated' });
    assert.deepEqual([sms, notificacoes], [[], []]);
});

test('corrigir numa unidade não cancela a espera de outra', async () => {
    await pedir({ type: 'created' }, 'd1');
    await pedir({ type: 'created' }, 'd2');
    await pedir({ type: 'cleared' }, 'd1');
    await avancar(60000);
    assert.equal(sms.length, 1);
});

test('corrigir um sensor não cancela a espera de outro no mesmo device', async () => {
    await pedir({ type: 'created' });
    await pedir({ type: 'created', variavel: 'pressao', variavelName: 'Pressao' });
    await pedir({ type: 'cleared' });
    await avancar(60000);
    assert.equal(sms.length, 1);
    assert.match(sms[0], /Pressao/);
});

test('falha no envio após a espera fica registada e não derruba o serviço', async () => {
    const erros = mock.method(console, 'error', () => {});
    await pedir({ type: 'created' });
    falhaTb = true;
    await avancar(60000);
    assert.equal(erros.mock.callCount(), 1);
    assert.equal(sms.length, 0);
});
