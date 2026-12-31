jest.mock('cloudinary', () => ({
  v2: { config: jest.fn(), uploader: { upload: jest.fn() } },
}));
const { v2: cloudinary } = require('cloudinary');
const { saveBase64Media } = require('../saveMediaCloudinary');

it.each([
  ['image/jpeg', 'IMAGE'],
  ['video/mp4', 'VIDEO'],
])('uploads %s with the correct Cloudinary resource type', async (mime, mediaType) => {
  const base64 = `data:${mime};base64,YWJj`;
  const mediaUrl = 'https://example.org/asset';
  cloudinary.uploader.upload.mockResolvedValueOnce({ secure_url: mediaUrl });
  await expect(saveBase64Media({ base64 })).resolves.toEqual({ mediaUrl, mediaType });
  expect(cloudinary.uploader.upload).toHaveBeenCalledWith(base64, {
    resource_type: mediaType.toLowerCase(),
    folder: 'instagram-autoposter',
  });
});

it.each([
  null,
  {},
  { base64: 'data:text/plain;base64,YQ==' },
  { base64: 'https://example.org/image' },
])('rejects missing or invalid media before upload: %j', async (media) => {
  cloudinary.uploader.upload.mockClear();
  await expect(saveBase64Media(media)).rejects.toThrow(/media/i);
  expect(cloudinary.uploader.upload).not.toHaveBeenCalled();
});

it('reports an upload failure without storing an unusable URL', async () => {
  cloudinary.uploader.upload.mockRejectedValueOnce(new Error('unavailable'));
  await expect(saveBase64Media({ base64: 'data:image/jpeg;base64,YQ==' })).rejects.toThrow(
    'Cloudinary upload failed',
  );
});

it('rejects an upload that did not return a secure media URL', async () => {
  cloudinary.uploader.upload.mockResolvedValueOnce({});
  await expect(saveBase64Media({ base64: 'data:image/jpeg;base64,YQ==' })).rejects.toThrow(
    'secure media URL',
  );
});
