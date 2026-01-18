// src/routes/generate.flutter.routes.js
const { Router } = require('express');
const { generateFlutterZip } = require('../controllers/generate.flutter.controller');
// const { auth } = require('../middlewares/auth');

const router = Router();
router.post('/flutter', /*auth,*/ generateFlutterZip);

module.exports = router;
