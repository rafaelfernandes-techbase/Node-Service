// Avisos de alarme à espera de confirmação: só são enviados se o alarme continuar
// ativo ao fim do tempo definido. Estado em memória, por isso perde-se num restart.
const pendentes = new Map();

function isHeld(key) {
    return pendentes.has(key);
}

function hold(key, ms, onExpire) {
    pendentes.set(key, setTimeout(() => {
        pendentes.delete(key);
        onExpire();
    }, ms));
}

function release(key) {
    clearTimeout(pendentes.get(key));
    pendentes.delete(key);
}

module.exports = { isHeld, hold, release };
