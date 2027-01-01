const mongoose = require('mongoose');
const bmToolController = require('../bmToolController');

const TOOL_CONDITIONS = ['Like New', 'Good', 'Worn', 'New', 'Used', 'Refurbished'];

const makeModels = ({ existingDoc = null, toolType = null } = {}) => {
  const BuildingTool = {
    findOne: jest.fn().mockResolvedValue(existingDoc),
    create: jest.fn().mockResolvedValue({}),
    findOneAndUpdate: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
    schema: { path: () => ({ enumValues: TOOL_CONDITIONS }) },
  };
  const ToolType = { findById: jest.fn().mockResolvedValue(toolType) };
  return { BuildingTool, ToolType };
};

const makeReq = () => ({
  body: {
    projectId: new mongoose.Types.ObjectId().toString(),
    toolId: new mongoose.Types.ObjectId().toString(),
    quantity: 1,
    priority: 'Low',
    estTime: '2 weeks',
    desc: 'Testing',
    makeModel: '',
    requestor: { requestorId: new mongoose.Types.ObjectId().toString() },
  },
});
const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.send = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe('bmPurchaseTools keeps the Add Tool condition', () => {
  it('copies "New" from the tool type to the new tool item', async () => {
    const { BuildingTool, ToolType } = makeModels({ toolType: { condition: 'New' } });

    await bmToolController(BuildingTool, ToolType).bmPurchaseTools(makeReq(), makeRes());

    expect(BuildingTool.create.mock.calls[0][0].condition).toBe('New');
  });

  it('leaves the model default when the tool type condition is not a valid tool item value', async () => {
    const { BuildingTool, ToolType } = makeModels({ toolType: { condition: 'Broken' } });

    await bmToolController(BuildingTool, ToolType).bmPurchaseTools(makeReq(), makeRes());

    expect(BuildingTool.create.mock.calls[0][0].condition).toBeUndefined();
  });

  it('leaves the model default when the tool type is not found', async () => {
    const { BuildingTool, ToolType } = makeModels({ toolType: null });

    await bmToolController(BuildingTool, ToolType).bmPurchaseTools(makeReq(), makeRes());

    expect(BuildingTool.create.mock.calls[0][0].condition).toBeUndefined();
  });

  it('does not recreate or change the condition of an existing tool item', async () => {
    const existingDoc = { _id: new mongoose.Types.ObjectId() };
    const { BuildingTool, ToolType } = makeModels({ existingDoc, toolType: { condition: 'New' } });

    await bmToolController(BuildingTool, ToolType).bmPurchaseTools(makeReq(), makeRes());

    expect(BuildingTool.create).not.toHaveBeenCalled();
    expect(ToolType.findById).not.toHaveBeenCalled();
    expect(BuildingTool.findOneAndUpdate).toHaveBeenCalled();
  });

  it.each([
    ['new', 'New'],
    ['used', 'Used'],
  ])('saves the form value "%s" as "%s"', async (saved, expected) => {
    const { BuildingTool, ToolType } = makeModels({ toolType: { condition: saved } });

    await bmToolController(BuildingTool, ToolType).bmPurchaseTools(makeReq(), makeRes());

    expect(BuildingTool.create.mock.calls[0][0].condition).toBe(expected);
  });
});
