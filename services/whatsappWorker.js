const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const Doctor = require('../models/doctor');
require('../models/speciality');

let qrActual = '';
let estadoWA = 'DESCONECTADO';
let client = null;
let campanaActiva = false;

// 1. Ganchos personalizados según especialidad
const ganchosPorEspecialidad = {
    odontologia: 'llevar su odontograma digital, presupuestos por tratamiento y récipes desde el teléfono',
    pediatria: 'tener a mano curvas de crecimiento, control de vacunas y enviar récipes en PDF por WhatsApp a los padres en segundos',
    ginecologia: 'llevar control prenatal, fecha probable de parto e informes ecográficos ordenados sin depender de carpetas',
    cardiologia: 'registrar evolución clínica, antecedentes y generar récipes e indicaciones médicas con su firma en segundos',
    dermatologia: 'llevar el registro fotográfico de evolución de cada paciente y generar récipes en PDF al instante',
    varias: 'centralizar las historias clínicas, agendas y récipes de todos los especialistas de su centro médico',
    default: 'llevar historias clínicas, evolución de pacientes y récipes con su firma desde el teléfono o la compu'
};

const saludos = ['Buenos días', 'Hola', 'Un cordial saludo'];

function formatearTelefonoVE(rawPhone) {
    if (!rawPhone) return null;
    let num = String(rawPhone).replace(/\D/g, '');
    if (num.startsWith('0')) num = '58' + num.substring(1);
    if (!num.startsWith('58') && num.length === 10) num = '58' + num;
    return num.length === 12 ? num : null;
}

function armarMensajeDoctor(doc) {
    const saludo = saludos[Math.floor(Math.random() * saludos.length)];
    const nombreCrudo = (doc.apellido || doc.nombre || doc.name || '').trim();
    const nombreMostrar = nombreCrudo && nombreCrudo !== 'Doctor/a'
        ? `Dr./Dra. ${nombreCrudo}`
        : 'Estimado(a) Doctor(a)';

    const espNombre = doc.speciality?.nombre || '';
    const espLimpia = espNombre.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const clave = Object.keys(ganchosPorEspecialidad).find(k => espLimpia.includes(k)) || 'default';
    const gancho = ganchosPorEspecialidad[clave];

    const contextoLugar = doc.ubicacion
        ? `Vi su perfil profesional en ${doc.ubicacion}${espNombre ? ` (${espNombre})` : ''}`
        : `Vi su perfil profesional${espNombre ? ` en el área de ${espNombre}` : ''}`;

    return `${saludo} ${nombreMostrar}, le saluda Malcolm, desarrollador de software médico acá en Caracas. ${contextoLugar} y creé Klyntic, una plataforma hecha a la medida para médicos aquí en Venezuela para ${gancho}. ¿Me permite enviarle un video corto de 1 minuto para mostrarle cómo funciona?`;
}

// 2. Inicialización SOLO en local (evita caída en Render)
if (process.env.ENABLE_WHATSAPP === 'true') {
    client = new Client({
        authStrategy: new LocalAuth({ clientId: 'klyntic-prospectos' }),
        puppeteer: {
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        }
    });

    client.on('qr', (qr) => {
        qrActual = qr;
        estadoWA = 'ESPERANDO_QR';
        console.log('📲 Escanea el QR para activar campañas de WhatsApp:');
        qrcode.generate(qr, { small: true });
    });

    client.on('ready', () => {
        qrActual = '';
        estadoWA = 'CONECTADO';
        console.log('✅ Sesión de WhatsApp Prospección conectada.');
    });

    client.on('disconnected', () => {
        estadoWA = 'DESCONECTADO';
    });

    client.on('message', async (msg) => {
        const numeroRemitente = msg.from.replace('@c.us', '');
        const ultimos10 = numeroRemitente.slice(-10);

        const doctor = await Doctor.findOneAndUpdate(
            {
                phone: { $regex: ultimos10 + '$' },
                whatsapp_enviado: true,
                estado_seguimiento: 'WHATSAPP_ENVIADO'
            },
            {
                estado_seguimiento: 'INTERESADO_ESPERA_DATOS',
                propuesta: `Respondió por WA: "${msg.body}"`
            },
            { new: true }
        );

        if (doctor) {
            console.log(`🔥 ¡RESPUESTA RECIBIDA! Dr. ${doctor.nombre || doctor.apellido || doctor.name}: ${msg.body}`);
        }
    });

    client.initialize();
} else {
    console.log('☁️ Modo Nube (Render): Worker de WhatsApp desactivado para ahorrar RAM.');
}

// 3. Funciones exportadas para el controlador
const getEstadoWA = () => ({ estadoWA, qrActual });

async function iniciarLoteWhatsApp(limite = 18) {
    if (!client || estadoWA !== 'CONECTADO') {
        return { ok: false, msg: `WhatsApp no está conectado en este servidor (Estado: ${estadoWA}).` };
    }
    if (campanaActiva) {
        return { ok: false, msg: 'Ya hay una campaña enviándose en segundo plano.' };
    }

    const candidatos = await Doctor.find({
        estado_seguimiento: 'PENDIENTE',
        whatsapp_enviado: { $ne: true },
        phone: { $exists: true, $ne: '' }
    })
        .populate('speciality')
        .limit(limite);

    if (pendientesVacio(candidatos)) {
        return { ok: false, msg: 'No hay médicos pendientes con teléfono válido.' };
    }

    campanaActiva = true;
    procesarEnvios(candidatos);

    return { ok: true, msg: `Enviando mensajes a ${candidatos.length} médicos en segundo plano...` };
}

function pendientesVacio(lista) {
    return !lista || lista.length === 0;
}

async function procesarEnvios(lista) {
    try {
        for (const doc of lista) {
            const telefonoFormat = formatearTelefonoVE(doc.phone);
            if (!telefonoFormat) {
                console.log(`⚠️ Teléfono inválido para ${doc.nombre || doc.name}: ${doc.phone}`);
                await Doctor.findByIdAndUpdate(doc._id, {
                    whatsapp_enviado: true,
                    negociacion: 'Teléfono inválido'
                });
                continue;
            }

            const chatId = `${telefonoFormat}@c.us`;
            const tieneWA = await client.isRegisteredUser(chatId);

            if (!tieneWA) {
                await Doctor.findByIdAndUpdate(doc._id, {
                    whatsapp_enviado: true,
                    negociacion: 'Número sin WhatsApp'
                });
                continue;
            }

            const chat = await client.getChatById(chatId);
            const mensaje = armarMensajeDoctor(doc);

            await chat.sendStateTyping();
            await new Promise(r => setTimeout(r, Math.floor(Math.random() * 4000) + 4000));

            await client.sendMessage(chatId, mensaje);

            await Doctor.findByIdAndUpdate(doc._id, {
                whatsapp_enviado: true,
                fecha_whatsapp: new Date(),
                estado_seguimiento: 'WHATSAPP_ENVIADO',
                notificado: true
            });

            console.log(`✉️ Enviado a ${doc.nombre || doc.apellido || doc.name || doc.phone} (${doc.speciality?.nombre || 'General'})`);

            const pausa = Math.floor(Math.random() * (180000 - 90000 + 1)) + 90000;
            await new Promise(r => setTimeout(r, pausa));
        }
    } catch (error) {
        console.error('Error en el ciclo de WhatsApp:', error);
    } finally {
        campanaActiva = false;
        console.log('🏁 Lote de WhatsApp finalizado.');
    }
}

module.exports = { iniciarLoteWhatsApp, getEstadoWA };
