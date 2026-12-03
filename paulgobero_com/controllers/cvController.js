const multer = require('multer');
const { randomBytes } = require('crypto');
const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const Author = require('../models/author');
const { BUCKET_NAME } = require('../configs/config');
const { s3Client } = require('../utils/controllerUtils');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('cv');

exports.upload = (req, res, next) => {
  if (req.userinfo.role !== 'admin') return res.status(403).send('Administrator access is required');
  upload(req, res, async (error) => {
    if (error) return res.status(400).send(error.code === 'LIMIT_FILE_SIZE' ? 'CV must be no larger than 5 MB.' : 'Unable to process the CV upload.');
    if (!req.file || req.file.mimetype !== 'application/pdf' || req.file.buffer.subarray(0, 5).toString() !== '%PDF-') {
      return res.status(400).send('Please upload a valid PDF CV.');
    }
    const key = `cv/${randomBytes(24).toString('hex')}.pdf`;
    let uploaded = false;
    try {
      const owner = await Author.findOne({ authorStatus: 'owner' });
      if (!owner) return res.status(404).send('Portfolio owner not found.');
      await s3Client.send(new PutObjectCommand({ Bucket: BUCKET_NAME, Key: key, Body: req.file.buffer, ContentType: 'application/pdf', ContentDisposition: 'attachment; filename="CV.pdf"' }));
      uploaded = true;
      const previousKey = owner.cvKey;
      owner.cvKey = key;
      await owner.save();
      if (previousKey) {
        try { await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: previousKey })); }
        catch (cleanupError) { console.error('Could not remove previous CV', cleanupError); }
      }
      return res.redirect('/portfolio/admin?cv=uploaded');
    } catch (err) {
      if (uploaded) {
        try { await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: key })); }
        catch (cleanupError) { console.error('Could not remove uploaded CV', cleanupError); }
      }
      return next(err);
    }
  });
};

exports.download = async (req, res, next) => {
  try {
    const owner = await Author.findOne({ authorStatus: 'owner' });
    if (!owner || !owner.cvKey) return res.status(404).send('No CV is available yet.');
    const url = await getSignedUrl(s3Client, new GetObjectCommand({ Bucket: BUCKET_NAME, Key: owner.cvKey, ResponseContentDisposition: 'attachment; filename="CV.pdf"', ResponseContentType: 'application/pdf' }), { expiresIn: 60 });
    res.set('Cache-Control', 'no-store');
    return res.redirect(url);
  } catch (error) { return next(error); }
};
