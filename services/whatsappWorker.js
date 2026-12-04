const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const Doctor = require('../models/doctor');
require('../models/speciality'); // Asegura que Mongoose tenga registrado 'speciality'
let qrActual = '';
let estadoWA = 'DESCONECTADO';
let client = null;

// 1. Ganchos personalizados según el nombre en tu colección 'specialities'
const ganchosPorEspecialidad = {
    odontologia: 'llevar su odontograma digital, presupuestos por tratamiento y récipes desde el teléfono',
    pediatria: 'tener a mano curvas de crecimiento, control de vacunas y enviar récipes en PDF por WhatsApp a los padres en segundos',
    ginecologia: 'llevar control prenatal, fecha probable de parto e informes ecográficos ordenados sin depender de carpetas',
    cardiologia: 'registrar evolución clínica, antecedentes y generar récipes e indicaciones médicas con su firma en segundos',
    dermatologia: 'llevar el registro fotográfico de evolución de cada paciente y generar récipes en PDF al instante',
    default: 'llevar historias clínicas, evolución de pacientes y récipes con su firma desde el teléfono o la compu'
};

const saludos = ['Buenos días', 'Hola', 'Un cordial saludo'];

// Limpia teléfonos tipo "0414-123.45.67" o "+58412..." a "584141234567"
function formatearTelefonoVE(rawPhone) {
    if (!rawPhone) return null;
    let num = rawPhone.replace(/\D/g, ''); // Deja solo dígitos
    if (num.startsWith('0')) num = '58' + num.substring(1);
    if (!num.startsWith('58') && num.length === 10) num = '58' + num;
    return num.length === 12 ? num : null;
}

function armarMensajeDoctor(doc) {
    const saludo = saludos[Math.floor(Math.random() * saludos.length)];
    // Usa apellido si existe, si no nombre o name
    const nombreCrudo = (doc.apellido || doc.nombre || doc.name || '').trim();
    const nombreMostrar = nombreCrudo && nombreCrudo !== 'Doctor/a'
        ? `Dr./Dra. ${nombreCrudo}`
        : 'Estimado(a) Doctor(a)';
    // Obtiene el nombre de la especialidad desde el populate
    const espNombre = doc.speciality?.nombre || '';
    const espLimpia = espNombre.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const clave = Object.keys(ganchosPorEspecialidad).find(k => espLimpia.includes(k)) || 'default';
    const gancho = ganchosPorEspecialidad[clave];

    // Si tiene clínica en 'ubicacion' (ej: Razetti), la menciona para generar confianza
    const contextoLugar = doc.ubicacion
        ? `Vi su perfil profesional en ${doc.ubicacion}${espNombre ? ` (${espNombre})` : ''}`
        : `Vi su perfil profesional${espNombre ? ` en el área de ${espNombre}` : ''}`;

    // Sin enlaces en el primer contacto para proteger tu línea Business
    return `${saludo} ${nombreMostrar}, le saluda Malcolm Cordova, desarrollador de software médico acá en Caracas. ${contextoLugar} y creé Klyntic, una plataforma hecha a la medida para médicos aquí en Venezuela para ${gancho}. ¿Me permite enviarle un video corto de 1 minuto para mostrarle cómo funciona?`;
}

// 2. Inicialización ligera de WhatsApp Web
// 🔒 SOLO INICIA PUPPETEER SI ESTÁS EN LOCAL (con ENABLE_WHATSAPP=true en tu .env local)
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
            console.log(`🔥 ¡RESPUESTA RECIBIDA! Dr. ${doctor.nombre || doctor.apellido}: ${msg.body}`);
        }
    });

    client.initialize();
} else {
    console.log('☁️ Modo Nube (Render): Worker de WhatsApp desactivado para ahorrar RAM.');
}

// 4. Función principal para disparar desde tu botón en Angular
let campanaActiva = false;

async function iniciarLoteWhatsApp(limite = 18) {
    if (estadoWA !== 'CONECTADO') {
        return { ok: false, msg: `WhatsApp no está conectado (Estado: ${estadoWA}). Escanea el QR primero.` };
    }
    if (campanaActiva) {
        return { ok: false, msg: 'Ya hay una campaña enviándose en segundo plano.' };
    }

    // Busca médicos PENDIENTES, que tengan teléfono y no hayan recibido WhatsApp aún
    const candidatos = await Doctor.find({
        estado_seguimiento: 'PENDIENTE',
        whatsapp_enviado: { $ne: true },
        phone: { $exists: true, $ne: '' }
    })
        .populate('speciality')
        .limit(limite);

    if (candidatos.length === 0) {
        return { ok: false, msg: 'No hay médicos pendientes con teléfono válido.' };
    }

    campanaActiva = true;
    procesarEnvios(candidatos); // Corre asíncrono para no colgar la petición de Angular

    return { ok: true, msg: `Enviando mensajes a ${candidatos.length} médicos en segundo plano...` };
}

async function procesarEnvios(lista) {
    try {
        for (const doc of lista) {
            const telefonoFormat = formatearTelefonoVE(doc.phone);
            if (!telefonoFormat) {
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

            // Simula escritura humana
            await chat.sendStateTyping();
            await new Promise(r => setTimeout(r, Math.floor(Math.random() * 4000) + 4000));

            await client.sendMessage(chatId, mensaje);

            // Marca en MongoDB Atlas para no repetir nunca
            await Doctor.findByIdAndUpdate(doc._id, {
                whatsapp_enviado: true,
                fecha_whatsapp: new Date(),
                estado_seguimiento: 'WHATSAPP_ENVIADO',
                notificado: true
            });

            console.log(`✉️ Enviado a ${doc.nombre || doc.apellido || doc.name || doc.phone} (${doc.speciality?.nombre || 'General'})`);

            // Pausa aleatoria segura entre 90s y 180s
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

client.initialize();
module.exports = { iniciarLoteWhatsApp, getEstadoWA };
