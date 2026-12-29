const { Readable } = require('stream');
const FormData = require('form-data');
const { bmPurchaseAttachmentUpload } = require('../bmPurchaseAttachmentUpload');

const user = { requestorId: 'buyer' };
const file = Buffer.from('supplier quote');
const limit = 5 * 1024 * 1024;

// Pass a real multipart stream through Multer without starting an HTTP server.
const upload = async (form, authenticatedUser) => {
  const body = form.getBuffer();
  const req = Readable.from([body]);
  req.headers = { ...form.getHeaders(), 'content-length': String(body.length) };
  req.is = (type) => type === 'multipart/form-data';
  req.user = authenticatedUser;
  req.body = { requestor: authenticatedUser };
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  await new Promise((resolve) => {
    res.json.mockImplementation(resolve);
    next.mockImplementation(resolve);
    bmPurchaseAttachmentUpload(req, res, next);
  });
  return { req, res, next };
};

describe('bmPurchaseAttachmentUpload', () => {
  it('passes JSON requests through without replacing the body', () => {
    const body = { requestor: user, quantity: 2 };
    const req = { is: () => false, body };
    const next = jest.fn();
    bmPurchaseAttachmentUpload(req, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toBe(body);
  });

  it.each([
    ['quote.pdf', 'application/pdf'],
    ['photo.png', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
  ])(
    'keeps %s in memory and restores the authenticated requestor',
    async (filename, contentType) => {
      const form = new FormData();
      form.append('quantity', '2');
      form.append('attachment', file, { filename, contentType });
      const { req, next } = await upload(form, user);
      expect(next).toHaveBeenCalledTimes(1);
      expect(req.body).toEqual({ quantity: '2', requestor: user });
      expect(req.file).toMatchObject({ originalname: filename, mimetype: contentType });
      expect(req.file.buffer).toEqual(file);
    },
  );

  it('allows a multipart request without a file or authenticated user', async () => {
    const form = new FormData();
    form.append('quantity', '2');
    const { req, next } = await upload(form);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toEqual({ quantity: '2' });
    expect(req.file).toBeUndefined();
  });

  it.each([
    ['unsupported MIME type', 'attachment', 'text/plain', file],
    ['oversized PDF', 'attachment', 'application/pdf', Buffer.alloc(limit + 1)],
    ['unexpected field', 'other', 'application/pdf', file],
  ])('rejects an %s with a field-specific 400 response', async (_, field, contentType, data) => {
    const form = new FormData();
    form.append(field, data, { filename: 'quote.pdf', contentType });
    const { res, next } = await upload(form, user);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      field: 'attachment',
      message: 'Invalid attachment. Use PDF, PNG, JPG, or JPEG under 5MB.',
    });
  });
});
