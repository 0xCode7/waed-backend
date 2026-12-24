// ربط ملاحظة السلوك في تقييم اليوم بكارت الطالب: وجود الملاحظة ينشئ/يحدّث سجلًا، وحذفها يحذفه.
const StudentIncident = require("../models/studentIncidentModel");
const { sessionDay } = require("./education");

async function syncFromEvaluation({ record, session, halaqa, user }) {
  try {
    const note = record?.evaluation?.behaviorNote;
    if (!note) {
      await StudentIncident.deleteOne({ followUp: record._id, source: "daily_evaluation" });
      return;
    }
    await StudentIncident.updateOne(
      { followUp: record._id },
      {
        $set: { description: note, day: sessionDay(session), halaqa: halaqa._id },
        $setOnInsert: { student: record.student, kind: "behavior", source: "daily_evaluation", createdBy: user._id, createdByName: user.name },
      },
      { upsert: true, runValidators: true },
    );
  } catch (error) {
    console.error("[incidents] sync from evaluation failed:", error.message);
  }
}

module.exports = { syncFromEvaluation };
