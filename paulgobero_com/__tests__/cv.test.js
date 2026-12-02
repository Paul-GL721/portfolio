const express = require('express');
const request = require('supertest');

jest.mock('../models/author', () => ({ findOne: jest.fn() }));
jest.mock('../utils/controllerUtils', () => ({ s3Client: { send: jest.fn() } }));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }));
const Author = require('../models/author');
const { s3Client } = require('../utils/controllerUtils');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const cv = require('../controllers/cvController');

function app(role = 'admin') {
  const server = express();
  server.use((req, res, next) => { req.userinfo = { role }; next(); });
  server.post('/cv', cv.upload);
  server.get('/cv', cv.download);
  server.use((error, req, res, next) => res.status(500).send('Storage error'));
  return server;
}

beforeEach(() => jest.resetAllMocks());

test('only admins can upload and non-PDF files are rejected', async () => {
  await request(app('user')).post('/cv').attach('cv', Buffer.from('%PDF-test'), 'cv.pdf').expect(403);
  await request(app()).post('/cv').attach('cv', Buffer.from('not a PDF'), { filename: 'cv.pdf', contentType: 'application/pdf' }).expect(400);
  expect(s3Client.send).not.toHaveBeenCalled();
});

test('uploads the new PDF before saving it and removes the previous object', async () => {
  const owner = { cvKey: 'old.pdf', save: jest.fn().mockResolvedValue() };
  Author.findOne.mockResolvedValue(owner);
  s3Client.send.mockResolvedValue({});
  await request(app()).post('/cv').attach('cv', Buffer.from('%PDF-test'), 'cv.pdf').expect(302).expect('Location', '/portfolio/admin?cv=uploaded');
  expect(owner.cvKey).toMatch(/^cv\/.+\.pdf$/);
  expect(owner.save).toHaveBeenCalled();
  expect(s3Client.send.mock.calls[0][0].input.Key).toBe(owner.cvKey);
  expect(s3Client.send.mock.calls[1][0].input.Key).toBe('old.pdf');
});

test('download redirects to a short-lived signed URL, or returns 404 when absent', async () => {
  Author.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ cvKey: 'cv/current.pdf' });
  getSignedUrl.mockResolvedValue('https://example.com/cv');
  await request(app()).get('/cv').expect(404);
  await request(app()).get('/cv').expect(302).expect('Location', 'https://example.com/cv').expect('Cache-Control', 'no-store');
  expect(getSignedUrl.mock.calls[0][1].input.Key).toBe('cv/current.pdf');
  expect(getSignedUrl.mock.calls[0][2].expiresIn).toBe(60);
});

test('storage failure does not replace the current CV', async () => {
  const owner = { cvKey: 'old.pdf', save: jest.fn() };
  Author.findOne.mockResolvedValue(owner);
  s3Client.send.mockRejectedValue(new Error('S3 unavailable'));
  await request(app()).post('/cv').attach('cv', Buffer.from('%PDF-test'), 'cv.pdf').expect(500);
  expect(owner.cvKey).toBe('old.pdf');
  expect(owner.save).not.toHaveBeenCalled();
});
