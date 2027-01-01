const { mockReq, mockRes, assertResMock } = require('../test');
const MouseoverText = require('../models/mouseoverText');
const mouseoverTextController = require('./mouseoverTextController');

const makeSut = () => {
  const { createMouseoverText, getMouseoverText, updateMouseoverText } =
    mouseoverTextController(MouseoverText);
  return { createMouseoverText, getMouseoverText, updateMouseoverText };
};

const flushPromises = () => new Promise(setImmediate);
// The shared mockReq requestor is an Administrator
const ownerRequestor = { ...mockReq.body.requestor, role: 'Owner' };

describe('mouseoverText Controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReq.params.id = '6237f9af9820a0134ca79c5g';
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('createMouseoverText method', () => {
    test('Ensure createMouseoverText returns 500 if any error when saving new mouseoverText', async () => {
      const { createMouseoverText } = makeSut();
      const newMockReq = {
        ...mockReq,
        body: {
          ...mockReq.body,
          requestor: ownerRequestor,
          newMouseoverText: 'some mouseoverText',
        },
      };
      jest
        .spyOn(MouseoverText.prototype, 'save')
        .mockImplementationOnce(() => Promise.reject(new Error('Error when saving')));

      const response = createMouseoverText(newMockReq, mockRes);
      await flushPromises();

      assertResMock(500, { err: new Error('Error when saving') }, response, mockRes);
    });
    test('Ensure createMouseoverText returns 201 if create new mouseoverText successfully', async () => {
      const { createMouseoverText } = makeSut();
      const newMockReq = {
        ...mockReq,
        body: {
          ...mockReq.body,
          requestor: ownerRequestor,
          newMouseoverText: 'new mouseoverText',
        },
      };
      mockRes.json = jest.fn();
      jest.spyOn(MouseoverText.prototype, 'save').mockResolvedValue({
        mouseoverText: 'new mouseoverText',
      });
      createMouseoverText(newMockReq, mockRes);
      await flushPromises();

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          mouseoverText: expect.objectContaining({
            mouseoverText: 'new mouseoverText',
          }),
        }),
      );
    });
  });
  describe('getMouseoverText method', () => {
    test('Ensure getMouseoverText returns 404 if any error when finding the mouseoverText', async () => {
      const { getMouseoverText } = makeSut();
      const newMockReq = {
        ...mockReq,
        body: {
          ...mockReq.body,
          mouseoverText: 'some mouseoverText',
        },
      };
      jest
        .spyOn(MouseoverText, 'find')
        .mockImplementationOnce(() => Promise.reject(new Error('Error when finding')));

      const response = getMouseoverText(newMockReq, mockRes);
      await flushPromises();

      assertResMock(404, new Error('Error when finding'), response, mockRes);
    });
    test('Ensure getMouseoverText returns 200 if get the mouseoverText successfully', async () => {
      const { getMouseoverText } = makeSut();
      const data = {
        mouseoverText: 'some get mouseoverText',
      };
      const newMockReq = {
        ...mockReq,
        body: {
          ...mockReq.body,
          mouseoverText: 'get mouseoverText',
        },
      };
      jest.spyOn(MouseoverText, 'find').mockImplementationOnce(() => Promise.resolve(data));
      const response = getMouseoverText(newMockReq, mockRes);
      await flushPromises();

      assertResMock(200, data, response, mockRes);
    });
  });
  describe('updateMouseoverText method', () => {
    test('Ensure updateMouseoverText returns 500 if any error when finding the mouseoverText by Id', async () => {
      const { updateMouseoverText } = makeSut();
      const findByIdSpy = jest
        .spyOn(MouseoverText, 'findById')
        .mockImplementationOnce((_, cb) => cb(true, null));
      const response = updateMouseoverText(
        { ...mockReq, body: { ...mockReq.body, requestor: ownerRequestor } },
        mockRes,
      );
      await flushPromises();

      assertResMock(500, 'MouseoverText not found with the given ID', response, mockRes);
      expect(findByIdSpy).toHaveBeenCalledWith(mockReq.params.id, expect.anything());
    });
    test('Ensure updateMouseoverText returns 400 if any error when saving the mouseoverText', async () => {
      const { updateMouseoverText } = makeSut();
      const data = {
        mouseoverText: 'old mouseoverText',
        save: () => {},
      };
      const newMockReq = {
        ...mockReq,
        body: {
          ...mockReq.body,
          requestor: ownerRequestor,
          newMouseoverText: 'some new mouseoverText',
        },
      };
      const findByIdSpy = jest
        .spyOn(MouseoverText, 'findById')
        .mockImplementationOnce((_, cb) => cb(false, data));
      jest.spyOn(data, 'save').mockRejectedValueOnce(new Error('Error when saving'));
      const response = updateMouseoverText(newMockReq, mockRes);
      await flushPromises();
      expect(findByIdSpy).toHaveBeenCalledWith(mockReq.params.id, expect.anything());
      assertResMock(400, new Error('Error when saving'), response, mockRes);
    });
    test('Ensure updateMouseoverText returns 201 if updating mouseoverText successfully', async () => {
      const { updateMouseoverText } = makeSut();
      const data = {
        mouseoverText: 'some get mouseoverText',
        save: () => {},
      };
      const newMockReq = {
        ...mockReq,
        body: {
          ...mockReq.body,
          requestor: ownerRequestor,
          newMouseoverText: 'some new mouseoverText',
        },
      };
      const findByIdSpy = jest
        .spyOn(MouseoverText, 'findById')
        .mockImplementationOnce((_, cb) => cb(false, data));
      jest.spyOn(data, 'save').mockResolvedValueOnce(data);
      const response = updateMouseoverText(newMockReq, mockRes);
      await flushPromises();
      expect(findByIdSpy).toHaveBeenCalledWith(mockReq.params.id, expect.anything());
      assertResMock(201, data, response, mockRes);
    });
  });

  describe('Owner-only writes', () => {
    test('Ensure createMouseoverText returns 403 and saves nothing when the requestor is not an Owner', async () => {
      const { createMouseoverText } = makeSut();
      const saveSpy = jest.spyOn(MouseoverText.prototype, 'save');
      const newMockReq = {
        ...mockReq,
        body: { ...mockReq.body, newMouseoverText: 'some mouseoverText' },
      };
      createMouseoverText(newMockReq, mockRes);
      await flushPromises();
      expect(saveSpy).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledTimes(1);
      expect(mockRes.status).toHaveBeenCalledWith(403);
      expect(mockRes.send).toHaveBeenCalledWith({
        error: 'You are not authorized to create mouseoverText!',
      });
    });
    test('Ensure updateMouseoverText returns 403 and changes nothing when the requestor is not an Owner', async () => {
      const { updateMouseoverText } = makeSut();
      const findByIdSpy = jest.spyOn(MouseoverText, 'findById');
      const newMockReq = {
        ...mockReq,
        body: { ...mockReq.body, newMouseoverText: 'some new mouseoverText' },
      };
      updateMouseoverText(newMockReq, mockRes);
      await flushPromises();
      expect(findByIdSpy).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledTimes(1);
      expect(mockRes.status).toHaveBeenCalledWith(403);
      expect(mockRes.send).toHaveBeenCalledWith({
        error: 'You are not authorized to update mouseoverText!',
      });
    });
  });
});
