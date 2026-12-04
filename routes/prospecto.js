const { Router } = require('express');
const { 
  obtenerDoctoresCRM, 
  enviarCorreoIndividual, 
  enviarCampañaMasivaDoctores,
  importarProspectosInstagram,
  dispararCampanaWhatsApp,
  verEstadoWhatsApp
} = require('../controllers/prospectoController'); 

const router = Router();

// Rutas existentes
router.get('/', obtenerDoctoresCRM);
router.post('/enviar-correo', enviarCorreoIndividual);
router.post('/enviar-masivo', enviarCampañaMasivaDoctores);
router.post('/importar', importarProspectosInstagram);

// Nuevas rutas para automatización de WhatsApp
router.get('/whatsapp/estado', verEstadoWhatsApp);
router.post('/whatsapp/iniciar', dispararCampanaWhatsApp);

module.exports = router;
